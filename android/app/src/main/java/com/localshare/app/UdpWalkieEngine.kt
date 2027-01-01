package com.localshare.app

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import androidx.core.content.ContextCompat
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

class UdpWalkieEngine(
    private val context: Context,
    private val beacon: UdpDiscoveryBeacon,
    private val port: Int = 53319,
    private val onSpeakerChanged: (channel: String, speakerName: String?) -> Unit,
    private val onLevelChanged: (isInput: Boolean, level: Double) -> Unit
) {
    companion object {
        private val MAGIC = byteArrayOf('L'.code.toByte(), 'S'.code.toByte(), 'W'.code.toByte(), 'K'.code.toByte())
        private const val TYPE_START: Byte = 1
        private const val TYPE_PCM: Byte = 2
        private const val TYPE_STOP: Byte = 3
        private const val SAMPLE_RATE = 16000
    }

    private var socket: DatagramSocket? = null
    private var audioTrack: AudioTrack? = null
    private var audioRecord: AudioRecord? = null
    @Volatile
    private var running = false
    @Volatile
    private var transmitting = false
    @Volatile
    private var muted = false
    @Volatile
    private var currentChannel = "ch-1"
    private var seq = 0
    private var recvThread: Thread? = null
    private var txThread: Thread? = null

    fun setChannel(channel: String) {
        currentChannel = channel
    }

    fun setMuted(isMuted: Boolean) {
        muted = isMuted
    }

    fun start() {
        if (running) return
        running = true
        try {
            val minTrack = AudioTrack.getMinBufferSize(
                SAMPLE_RATE,
                AudioFormat.CHANNEL_OUT_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            )
            audioTrack = AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(SAMPLE_RATE)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build()
                )
                .setBufferSizeInBytes(maxOf(minTrack, 8192))
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build()
            audioTrack?.play()
        } catch (_: Exception) {
        }

        try {
            val sock = DatagramSocket(null).apply {
                reuseAddress = true
                broadcast = true
                bind(InetSocketAddress("0.0.0.0", port))
            }
            socket = sock

            recvThread = Thread {
                val buf = ByteArray(2048)
                while (running) {
                    try {
                        val pkt = DatagramPacket(buf, buf.size)
                        sock.receive(pkt)
                        handlePacket(pkt.data, pkt.length)
                    } catch (_: Exception) {
                        if (!running) break
                    }
                }
            }.apply {
                name = "UdpWalkieRecv"
                start()
            }
        } catch (_: Exception) {
        }
    }

    private fun channelByte(ch: String): Byte {
        val n = ch.removePrefix("ch-").toIntOrNull() ?: 1
        return n.coerceIn(1, 8).toByte()
    }

    private fun byteToChannel(b: Byte): String {
        val n = b.toInt().coerceIn(1, 8)
        return "ch-$n"
    }

    private fun buildPacket(type: Byte, channel: String, pcmBytes: ByteArray? = null, pcmLen: Int = 0): ByteArray {
        val nameBytes = beacon.getDeviceName().take(64).toByteArray(Charsets.UTF_8)
        val out = ByteArray(9 + nameBytes.size + pcmLen)
        System.arraycopy(MAGIC, 0, out, 0, 4)
        out[4] = type
        out[5] = channelByte(channel)
        seq = (seq + 1) and 0xFFFF
        out[6] = ((seq shr 8) and 0xFF).toByte()
        out[7] = (seq and 0xFF).toByte()
        out[8] = nameBytes.size.toByte()
        System.arraycopy(nameBytes, 0, out, 9, nameBytes.size)
        if (pcmBytes != null && pcmLen > 0) {
            System.arraycopy(pcmBytes, 0, out, 9 + nameBytes.size, pcmLen)
        }
        return out
    }

    private fun sendToPeers(packet: ByteArray) {
        val sock = socket ?: return
        val targets = linkedSetOf(UdpDiscoveryBeacon.MULTICAST_ADDR)
        for (p in beacon.getPeers()) {
            targets.add(p.ip)
        }
        for (ip in targets) {
            try {
                sock.send(DatagramPacket(packet, packet.size, InetAddress.getByName(ip), port))
            } catch (_: Exception) {
            }
        }
    }

    private fun playRogerTone(start: Boolean) {
        val track = audioTrack ?: return
        val samples = 1440 // 90ms @ 16kHz
        val pcm = ShortArray(samples)
        val f1 = if (start) 780.0 else 1240.0
        val f2 = if (start) 1180.0 else 920.0
        for (i in 0 until samples) {
            val t = i.toDouble() / SAMPLE_RATE
            val freq = f1 + (f2 - f1) * (i.toDouble() / samples)
            val env = 1.0 - (i.toDouble() / samples)
            pcm[i] = (sin(2.0 * Math.PI * freq * t) * 2600.0 * env).toInt().toShort()
        }
        try {
            track.write(pcm, 0, pcm.size)
        } catch (_: Exception) {
        }
    }

    fun startPtt(channel: String): Boolean {
        if (transmitting) return true
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            return false
        }
        currentChannel = channel

        val minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        val record = try {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                maxOf(minBuf, 4096)
            )
        } catch (_: SecurityException) {
            return false
        }
        if (record.state != AudioRecord.STATE_INITIALIZED) {
            record.release()
            return false
        }

        audioRecord = record
        transmitting = true
        record.startRecording()
        playRogerTone(true)
        Thread { sendToPeers(buildPacket(TYPE_START, channel)) }.start()

        txThread = Thread {
            val shorts = ShortArray(512) // 1024 bytes = 32ms frame
            val bytes = ByteArray(shorts.size * 2)
            while (transmitting) {
                val read = record.read(shorts, 0, shorts.size)
                if (read > 0) {
                    var sumSq = 0.0
                    for (i in 0 until read) {
                        val s = shorts[i]
                        val norm = s / 32768.0
                        sumSq += norm * norm
                        bytes[i * 2] = (s.toInt() and 0xFF).toByte()
                        bytes[i * 2 + 1] = ((s.toInt() shr 8) and 0xFF).toByte()
                    }
                    val level = min(1.0, sqrt(sumSq / read) * 3.5)
                    onLevelChanged(true, level)
                    sendToPeers(buildPacket(TYPE_PCM, channel, bytes, read * 2))
                }
            }
        }.apply {
            name = "UdpWalkieTx"
            start()
        }
        return true
    }

    fun stopPtt() {
        if (!transmitting) return
        transmitting = false
        try {
            txThread?.join(250)
        } catch (_: InterruptedException) {
        }
        txThread = null
        try {
            audioRecord?.stop()
        } catch (_: Exception) {
        }
        try {
            audioRecord?.release()
        } catch (_: Exception) {
        }
        audioRecord = null
        onLevelChanged(true, 0.0)
        playRogerTone(false)
        val ch = currentChannel
        Thread { sendToPeers(buildPacket(TYPE_STOP, ch)) }.start()
    }

    private fun handlePacket(data: ByteArray, length: Int) {
        if (length < 9) return
        if (data[0] != MAGIC[0] || data[1] != MAGIC[1] || data[2] != MAGIC[2] || data[3] != MAGIC[3]) return

        val type = data[4]
        val ch = byteToChannel(data[5])
        if (ch != currentChannel) return

        val nameLen = data[8].toInt() and 0xFF
        if (9 + nameLen > length) return
        val senderName = String(data, 9, nameLen, Charsets.UTF_8)
        if (senderName == beacon.getDeviceName()) return

        when (type) {
            TYPE_START -> {
                if (!muted) playRogerTone(true)
                onSpeakerChanged(ch, senderName)
            }
            TYPE_STOP -> {
                if (!muted) playRogerTone(false)
                onSpeakerChanged(ch, null)
                onLevelChanged(false, 0.0)
            }
            TYPE_PCM -> {
                if (muted) return
                val pcmOffset = 9 + nameLen
                val pcmLen = length - pcmOffset
                if (pcmLen <= 0) return
                audioTrack?.write(data, pcmOffset, pcmLen)

                // Compute RMS for UI meter
                val shortBuf = ByteBuffer.wrap(data, pcmOffset, pcmLen).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
                var sumSq = 0.0
                val count = shortBuf.remaining()
                while (shortBuf.hasRemaining()) {
                    val norm = shortBuf.get() / 32768.0
                    sumSq += norm * norm
                }
                if (count > 0) {
                    onLevelChanged(false, min(1.0, sqrt(sumSq / count) * 3.5))
                }
            }
        }
    }

    fun stop() {
        running = false
        stopPtt()
        try {
            socket?.close()
        } catch (_: Exception) {
        }
        try {
            audioTrack?.stop()
            audioTrack?.release()
        } catch (_: Exception) {
        }
        socket = null
        audioTrack = null
    }
}
