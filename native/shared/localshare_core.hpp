#pragma once

#ifdef _WIN32
  #ifndef WIN32_LEAN_AND_MEAN
    #define WIN32_LEAN_AND_MEAN
  #endif
  #include <winsock2.h>
  #include <ws2tcpip.h>
  #include <iphlpapi.h>
  #include <shlobj.h>
  #include <shellapi.h>
  #include <winhttp.h>
  using SocketHandle = SOCKET;
  static constexpr SocketHandle kInvalidSocket = INVALID_SOCKET;
  inline void closeSock(SocketHandle s) { if (s != INVALID_SOCKET) closesocket(s); }
#else
  #include <arpa/inet.h>
  #include <ifaddrs.h>
  #include <net/if.h>
  #include <netdb.h>
  #include <netinet/in.h>
  #include <pwd.h>
  #include <sys/socket.h>
  #include <sys/stat.h>
  #include <sys/types.h>
  #include <unistd.h>
  using SocketHandle = int;
  static constexpr SocketHandle kInvalidSocket = -1;
  inline void closeSock(SocketHandle s) { if (s >= 0) ::close(s); }
#endif

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cctype>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <map>
#include <mutex>
#include <random>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include "offline_ui_embedded.h"

namespace fs = std::filesystem;

struct PeerInfo {
  std::string id;
  std::string name;
  std::string type;
  std::string os;
  std::string ip;
  int httpPort = 53318;
  int walkiePort = 45890;
  long long lastSeenMs = 0;
};

struct ReceivedFileRecord {
  std::string savedName;
  std::string savedPath;
  std::string senderName;
  long long fileSize = 0;
  long long timestampMs = 0;
};

struct LocalChatRecord {
  std::string id;
  std::string senderName;
  std::string text;
  bool mine = false;
  long long timestampMs = 0;
};

inline long long nowMs() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(
             std::chrono::system_clock::now().time_since_epoch())
      .count();
}

inline std::string jsonEscape(const std::string& s) {
  std::string out;
  out.reserve(s.size() + 8);
  for (unsigned char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out.push_back(static_cast<char>(c));
        }
    }
  }
  return out;
}

inline std::string extractJsonString(const std::string& json, const std::string& key) {
  std::string pat = "\"" + key + "\"";
  auto pos = json.find(pat);
  if (pos == std::string::npos) return "";
  pos = json.find(':', pos + pat.size());
  if (pos == std::string::npos) return "";
  pos++;
  while (pos < json.size() && std::isspace(static_cast<unsigned char>(json[pos]))) pos++;
  if (pos >= json.size() || json[pos] != '"') return "";
  pos++;
  std::string out;
  while (pos < json.size()) {
    char c = json[pos++];
    if (c == '\\' && pos < json.size()) {
      char n = json[pos++];
      if (n == 'n') out.push_back('\n');
      else if (n == 'r') out.push_back('\r');
      else if (n == 't') out.push_back('\t');
      else out.push_back(n);
    } else if (c == '"') {
      break;
    } else {
      out.push_back(c);
    }
  }
  return out;
}

inline int extractJsonInt(const std::string& json, const std::string& key, int fallback) {
  std::string pat = "\"" + key + "\"";
  auto pos = json.find(pat);
  if (pos == std::string::npos) return fallback;
  pos = json.find(':', pos + pat.size());
  if (pos == std::string::npos) return fallback;
  pos++;
  while (pos < json.size() && std::isspace(static_cast<unsigned char>(json[pos]))) pos++;
  int sign = 1;
  if (pos < json.size() && json[pos] == '-') { sign = -1; pos++; }
  long long val = 0;
  bool any = false;
  while (pos < json.size() && std::isdigit(static_cast<unsigned char>(json[pos]))) {
    any = true;
    val = val * 10 + (json[pos++] - '0');
  }
  return any ? static_cast<int>(val * sign) : fallback;
}

inline std::string urlDecode(const std::string& in) {
  std::string out;
  out.reserve(in.size());
  for (size_t i = 0; i < in.size(); ++i) {
    if (in[i] == '%' && i + 2 < in.size()) {
      int v = 0;
      if (std::sscanf(in.substr(i + 1, 2).c_str(), "%x", &v) == 1) {
        out.push_back(static_cast<char>(v));
        i += 2;
        continue;
      }
    } else if (in[i] == '+') {
      out.push_back(' ');
      continue;
    }
    out.push_back(in[i]);
  }
  return out;
}

inline std::string urlEncode(const std::string& in) {
  std::ostringstream os;
  for (unsigned char c : in) {
    if (std::isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') {
      os << static_cast<char>(c);
    } else {
      char buf[4];
      std::snprintf(buf, sizeof(buf), "%%%02X", c);
      os << buf;
    }
  }
  return os.str();
}

inline std::string sanitizeFilename(const std::string& raw) {
  std::string name = raw;
  auto slash = name.find_last_of("/\\");
  if (slash != std::string::npos) name = name.substr(slash + 1);
  std::string clean;
  for (unsigned char c : name) {
    if (c < 0x20 || c == '<' || c == '>' || c == ':' || c == '"' ||
        c == '/' || c == '\\' || c == '|' || c == '?' || c == '*') {
      clean.push_back('_');
    } else {
      clean.push_back(static_cast<char>(c));
    }
  }
  while (!clean.empty() && (clean.front() == '.' || clean.front() == ' ')) clean.erase(clean.begin());
  if (clean.empty()) clean = "received-file";
  return clean;
}

inline std::string generateUuid() {
  std::random_device rd;
  std::mt19937_64 gen(rd());
  std::uniform_int_distribution<uint64_t> dis;
  uint64_t a = dis(gen), b = dis(gen);
  char buf[40];
  std::snprintf(buf, sizeof(buf), "%08x-%04x-%04x-%04x-%012llx",
                static_cast<unsigned>(a >> 32),
                static_cast<unsigned>((a >> 16) & 0xFFFF),
                static_cast<unsigned>((a & 0x0FFF) | 0x4000),
                static_cast<unsigned>(((b >> 48) & 0x3FFF) | 0x8000),
                static_cast<unsigned long long>(b & 0xFFFFFFFFFFFFULL));
  return std::string(buf);
}

inline std::string getHostComputerName() {
  char buf[256] = {0};
  if (gethostname(buf, sizeof(buf) - 1) == 0 && buf[0] != '\0') {
    return std::string(buf);
  }
  return "LocalShare-PC";
}

inline fs::path getConfigDir() {
#ifdef _WIN32
  PWSTR appData = nullptr;
  fs::path base;
  if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &appData)) && appData) {
    int len = WideCharToMultiByte(CP_UTF8, 0, appData, -1, nullptr, 0, nullptr, nullptr);
    std::string s(len > 0 ? len - 1 : 0, '\0');
    if (len > 1) WideCharToMultiByte(CP_UTF8, 0, appData, -1, &s[0], len, nullptr, nullptr);
    CoTaskMemFree(appData);
    base = fs::path(s) / "LocalShare";
  } else {
    base = fs::temp_directory_path() / "LocalShare";
  }
#else
  const char* home = std::getenv("HOME");
  fs::path base = fs::path(home ? home : "/tmp") / ".config" / "LocalShare";
#endif
  std::error_code ec;
  fs::create_directories(base, ec);
  return base;
}

inline fs::path getDownloadsLocalShareDir() {
#ifdef _WIN32
  PWSTR dl = nullptr;
  fs::path base;
  if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_Downloads, 0, nullptr, &dl)) && dl) {
    int len = WideCharToMultiByte(CP_UTF8, 0, dl, -1, nullptr, 0, nullptr, nullptr);
    std::string s(len > 0 ? len - 1 : 0, '\0');
    if (len > 1) WideCharToMultiByte(CP_UTF8, 0, dl, -1, &s[0], len, nullptr, nullptr);
    CoTaskMemFree(dl);
    base = fs::path(s) / "LocalShare";
  } else {
    base = fs::temp_directory_path() / "LocalShare";
  }
#else
  const char* home = std::getenv("HOME");
  fs::path base = fs::path(home ? home : "/tmp") / "Downloads" / "LocalShare";
#endif
  std::error_code ec;
  fs::create_directories(base, ec);
  return base;
}

inline fs::path resolveUniqueDestPath(const fs::path& dir, const std::string& rawName) {
  std::string clean = sanitizeFilename(rawName);
  auto dot = clean.find_last_of('.');
  std::string base = (dot != std::string::npos && dot > 0 && dot < clean.size() - 1)
                         ? clean.substr(0, dot)
                         : clean;
  std::string ext = (dot != std::string::npos && dot > 0 && dot < clean.size() - 1)
                        ? clean.substr(dot)
                        : "";
  fs::path candidate = dir / clean;
  int counter = 1;
  while (fs::exists(candidate) && counter < 1000) {
    candidate = dir / (base + " (" + std::to_string(counter++) + ")" + ext);
  }
  return candidate;
}

inline void openNativePath(const std::string& pathStr, bool revealOnly = false) {
#ifdef _WIN32
  int wlen = MultiByteToWideChar(CP_UTF8, 0, pathStr.c_str(), -1, nullptr, 0);
  if (wlen <= 0) return;
  std::wstring wp(wlen, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, pathStr.c_str(), -1, &wp[0], wlen);
  if (revealOnly) {
    std::wstring arg = L"/select,\"" + std::wstring(wp.c_str()) + L"\"";
    ShellExecuteW(nullptr, L"open", L"explorer.exe", arg.c_str(), nullptr, SW_SHOWNORMAL);
  } else {
    ShellExecuteW(nullptr, L"open", wp.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
  }
#else
  std::string target = revealOnly ? fs::path(pathStr).parent_path().string() : pathStr;
  pid_t pid = fork();
  if (pid == 0) {
    execlp("xdg-open", "xdg-open", target.c_str(), nullptr);
    _exit(0);
  }
#endif
}

inline std::string detectActiveLanIp() {
#ifdef _WIN32
  ULONG outBufLen = 16384;
  std::vector<char> buffer(outBufLen);
  PIP_ADAPTER_ADDRESSES addrs = reinterpret_cast<PIP_ADAPTER_ADDRESSES>(buffer.data());
  if (GetAdaptersAddresses(AF_INET, GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER, nullptr, addrs, &outBufLen) == ERROR_BUFFER_OVERFLOW) {
    buffer.resize(outBufLen);
    addrs = reinterpret_cast<PIP_ADAPTER_ADDRESSES>(buffer.data());
  }
  std::string bestIp = "127.0.0.1";
  int bestScore = -999;
  for (auto cur = addrs; cur != nullptr; cur = cur->Next) {
    if (cur->OperStatus != IfOperStatusUp) continue;
    if (cur->IfType == IF_TYPE_SOFTWARE_LOOPBACK) continue;
    std::wstring desc = cur->Description ? cur->Description : L"";
    bool isVirtual = desc.find(L"Hyper-V") != std::wstring::npos ||
                     desc.find(L"Virtual") != std::wstring::npos ||
                     desc.find(L"VMware") != std::wstring::npos ||
                     desc.find(L"WSL") != std::wstring::npos;
    for (auto ua = cur->FirstUnicastAddress; ua != nullptr; ua = ua->Next) {
      if (ua->Address.lpSockaddr && ua->Address.lpSockaddr->sa_family == AF_INET) {
        auto* sin = reinterpret_cast<sockaddr_in*>(ua->Address.lpSockaddr);
        char ipStr[INET_ADDRSTRLEN] = {0};
        inet_ntop(AF_INET, &sin->sin_addr, ipStr, sizeof(ipStr));
        std::string ip(ipStr);
        if (ip.rfind("127.", 0) == 0 || ip.rfind("169.254.", 0) == 0) continue;
        int score = isVirtual ? -50 : 100;
        if (ip.rfind("192.168.", 0) == 0) score += 20;
        if (score > bestScore) {
          bestScore = score;
          bestIp = ip;
        }
      }
    }
  }
  return bestIp;
#else
  struct ifaddrs* ifaddr = nullptr;
  if (getifaddrs(&ifaddr) != 0) return "127.0.0.1";
  std::string bestIp = "127.0.0.1";
  int bestScore = -999;
  for (auto* ifa = ifaddr; ifa != nullptr; ifa = ifa->ifa_next) {
    if (!ifa->ifa_addr || ifa->ifa_addr->sa_family != AF_INET) continue;
    if ((ifa->ifa_flags & IFF_UP) == 0 || (ifa->ifa_flags & IFF_LOOPBACK) != 0) continue;
    char ipStr[INET_ADDRSTRLEN] = {0};
    auto* sin = reinterpret_cast<sockaddr_in*>(ifa->ifa_addr);
    inet_ntop(AF_INET, &sin->sin_addr, ipStr, sizeof(ipStr));
    std::string ip(ipStr);
    std::string name(ifa->ifa_name ? ifa->ifa_name : "");
    bool isVirtual = name.rfind("docker", 0) == 0 || name.rfind("veth", 0) == 0 ||
                     name.rfind("virbr", 0) == 0 || name.rfind("tun", 0) == 0;
    int score = isVirtual ? -50 : 100;
    if (ip.rfind("192.168.", 0) == 0) score += 20;
    if (score > bestScore) {
      bestScore = score;
      bestIp = ip;
    }
  }
  freeifaddrs(ifaddr);
  return bestIp;
#endif
}

inline bool checkCloudOnline(int timeoutMs = 2800) {
#ifdef _WIN32
  HINTERNET hSession = WinHttpOpen(L"LocalShare/1.0", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
  if (!hSession) return false;
  WinHttpSetTimeouts(hSession, timeoutMs, timeoutMs, timeoutMs, timeoutMs);
  HINTERNET hConnect = WinHttpConnect(hSession, L"local-share-ten.vercel.app", INTERNET_DEFAULT_HTTPS_PORT, 0);
  bool ok = false;
  if (hConnect) {
    HINTERNET hReq = WinHttpOpenRequest(hConnect, L"GET", L"/api/health", nullptr, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, WINHTTP_FLAG_SECURE);
    if (hReq) {
      if (WinHttpSendRequest(hReq, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0) &&
          WinHttpReceiveResponse(hReq, nullptr)) {
        DWORD statusCode = 0, sz = sizeof(statusCode);
        WinHttpQueryHeaders(hReq, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX, &statusCode, &sz, WINHTTP_NO_HEADER_INDEX);
        ok = (statusCode == 200);
      }
      WinHttpCloseHandle(hReq);
    }
    WinHttpCloseHandle(hConnect);
  }
  WinHttpCloseHandle(hSession);
  return ok;
#else
  struct addrinfo hints{}, *res = nullptr;
  hints.ai_family = AF_UNSPEC;
  hints.ai_socktype = SOCK_STREAM;
  if (getaddrinfo("local-share-ten.vercel.app", "443", &hints, &res) != 0 || !res) return false;
  bool ok = false;
  for (auto* p = res; p != nullptr; p = p->ai_next) {
    SocketHandle s = socket(p->ai_family, p->ai_socktype, p->ai_protocol);
    if (s == kInvalidSocket) continue;
    struct timeval tv{ timeoutMs / 1000, (timeoutMs % 1000) * 1000 };
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&tv), sizeof(tv));
    setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, reinterpret_cast<const char*>(&tv), sizeof(tv));
    if (connect(s, p->ai_addr, static_cast<socklen_t>(p->ai_addrlen)) == 0) {
      ok = true;
      closeSock(s);
      break;
    }
    closeSock(s);
  }
  freeaddrinfo(res);
  return ok;
#endif
}

class LocalShareCore {
public:
  std::string deviceId;
  std::string deviceName;
  std::string osName;
  std::atomic<int> httpPort{53318};
  std::atomic<bool> running{false};

  LocalShareCore() {
#ifdef _WIN32
    WSADATA wsa{};
    WSAStartup(MAKEWORD(2, 2), &wsa);
    osName = "Windows";
    std::string suffix = "Windows PC";
#else
    osName = "Linux";
    std::string suffix = "Linux PC";
#endif
    auto cfgDir = getConfigDir();
    auto idFile = cfgDir / "device_id.txt";
    if (fs::exists(idFile)) {
      std::ifstream f(idFile);
      std::getline(f, deviceId);
    }
    if (deviceId.size() < 8) {
      deviceId = generateUuid();
      std::ofstream f(idFile);
      f << deviceId;
    }

    auto nameFile = cfgDir / "device_name.txt";
    if (fs::exists(nameFile)) {
      std::ifstream f(nameFile);
      std::getline(f, deviceName);
    }
    if (deviceName.empty()) {
      deviceName = getHostComputerName() + " - " + suffix;
    }
  }

  ~LocalShareCore() {
    stop();
#ifdef _WIN32
    WSACleanup();
#endif
  }

  void setDeviceName(const std::string& next) {
    if (next.empty()) return;
    std::lock_guard<std::mutex> lk(mu_);
    deviceName = next.substr(0, 64);
    std::ofstream f(getConfigDir() / "device_name.txt");
    f << deviceName;
  }

  std::string getLanUrl() {
    return "http://" + detectActiveLanIp() + ":" + std::to_string(httpPort.load());
  }

  void start() {
    if (running.exchange(true)) return;
    httpThread_ = std::thread([this]() { runHttpServer(); });
    udpThread_ = std::thread([this]() { runUdpBeacon(); });
  }

  void stop() {
    if (!running.exchange(false)) return;
    closeSock(httpListenSock_);
    httpListenSock_ = kInvalidSocket;
    closeSock(udpSock_);
    udpSock_ = kInvalidSocket;
    if (httpThread_.joinable()) httpThread_.join();
    if (udpThread_.joinable()) udpThread_.join();
  }

private:
  std::mutex mu_;
  std::map<std::string, PeerInfo> peers_;
  std::vector<ReceivedFileRecord> received_;
  std::vector<LocalChatRecord> chat_;
  SocketHandle httpListenSock_ = kInvalidSocket;
  SocketHandle udpSock_ = kInvalidSocket;
  std::thread httpThread_;
  std::thread udpThread_;

  void sendHttpResponse(SocketHandle sock, int code, const std::string& status,
                        const std::string& contentType, const std::string& body) {
    std::ostringstream hdr;
    hdr << "HTTP/1.1 " << code << " " << status << "\r\n"
        << "Content-Type: " << contentType << "\r\n"
        << "Content-Length: " << body.size() << "\r\n"
        << "Cache-Control: no-store\r\n"
        << "Connection: close\r\n\r\n";
    std::string h = hdr.str();
    send(sock, h.data(), static_cast<int>(h.size()), 0);
    if (!body.empty()) send(sock, body.data(), static_cast<int>(body.size()), 0);
  }

  std::map<std::string, std::string> parseQuery(const std::string& qs) {
    std::map<std::string, std::string> m;
    std::istringstream ss(qs);
    std::string pair;
    while (std::getline(ss, pair, '&')) {
      auto eq = pair.find('=');
      if (eq != std::string::npos) {
        m[urlDecode(pair.substr(0, eq))] = urlDecode(pair.substr(eq + 1));
      }
    }
    return m;
  }

  bool postJsonToPeer(const std::string& ip, int port, const std::string& path, const std::string& json) {
    SocketHandle s = socket(AF_INET, SOCK_STREAM, 0);
    if (s == kInvalidSocket) return false;
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<uint16_t>(port));
    inet_pton(AF_INET, ip.c_str(), &addr.sin_addr);
    if (connect(s, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0) {
      closeSock(s);
      return false;
    }
    std::ostringstream req;
    req << "POST " << path << " HTTP/1.1\r\n"
        << "Host: " << ip << ":" << port << "\r\n"
        << "Content-Type: application/json\r\n"
        << "Content-Length: " << json.size() << "\r\n"
        << "Connection: close\r\n\r\n"
        << json;
    std::string r = req.str();
    send(s, r.data(), static_cast<int>(r.size()), 0);
    char buf[256];
    recv(s, buf, sizeof(buf), 0);
    closeSock(s);
    return true;
  }

  void handleClient(SocketHandle client) {
    std::string rawHeader;
    std::vector<char> leftover;
    char buf[8192];
    while (rawHeader.find("\r\n\r\n") == std::string::npos && rawHeader.size() < 32768) {
      int n = recv(client, buf, sizeof(buf), 0);
      if (n <= 0) { closeSock(client); return; }
      rawHeader.append(buf, n);
    }
    auto hdrEnd = rawHeader.find("\r\n\r\n");
    if (hdrEnd == std::string::npos) { closeSock(client); return; }
    if (rawHeader.size() > hdrEnd + 4) {
      leftover.assign(rawHeader.begin() + hdrEnd + 4, rawHeader.end());
    }
    std::string hdrText = rawHeader.substr(0, hdrEnd);
    std::istringstream hss(hdrText);
    std::string reqLine;
    std::getline(hss, reqLine);
    if (!reqLine.empty() && reqLine.back() == '\r') reqLine.pop_back();
    auto sp1 = reqLine.find(' ');
    auto sp2 = reqLine.find(' ', sp1 == std::string::npos ? 0 : sp1 + 1);
    if (sp1 == std::string::npos || sp2 == std::string::npos) { closeSock(client); return; }
    std::string method = reqLine.substr(0, sp1);
    std::string target = reqLine.substr(sp1 + 1, sp2 - sp1 - 1);

    long long contentLength = -1;
    std::string line;
    while (std::getline(hss, line)) {
      if (!line.empty() && line.back() == '\r') line.pop_back();
      auto col = line.find(':');
      if (col != std::string::npos) {
        std::string k = line.substr(0, col);
        for (auto& ch : k) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
        if (k == "content-length") {
          contentLength = std::atoll(line.substr(col + 1).c_str());
        }
      }
    }

    std::string path = target;
    std::map<std::string, std::string> query;
    auto qpos = target.find('?');
    if (qpos != std::string::npos) {
      path = target.substr(0, qpos);
      query = parseQuery(target.substr(qpos + 1));
    }

    auto readBody = [&](size_t maxLen) -> std::string {
      std::string body(leftover.begin(), leftover.end());
      long long targetLen = contentLength >= 0 ? std::min<long long>(contentLength, static_cast<long long>(maxLen)) : 0;
      while (static_cast<long long>(body.size()) < targetLen) {
        int n = recv(client, buf, sizeof(buf), 0);
        if (n <= 0) break;
        body.append(buf, n);
      }
      if (static_cast<long long>(body.size()) > targetLen && targetLen >= 0) {
        body.resize(static_cast<size_t>(targetLen));
      }
      return body;
    };

    if (method == "GET" && (path == "/" || path == "/index.html")) {
      sendHttpResponse(client, 200, "OK", "text/html; charset=utf-8", OFFLINE_UI_HTML);
      closeSock(client);
      return;
    }

    if (method == "GET" && path == "/api/health") {
      sendHttpResponse(client, 200, "OK", "application/json",
                       "{\"ok\":true,\"app\":\"localshare\",\"mode\":\"native-offline\",\"version\":\"1.0.0\"}");
      closeSock(client);
      return;
    }

    if (method == "GET" && path == "/api/peer/info") {
      std::lock_guard<std::mutex> lk(mu_);
      std::ostringstream js;
      js << "{\"app\":\"localshare\",\"v\":2,\"deviceId\":\"" << jsonEscape(deviceId)
         << "\",\"name\":\"" << jsonEscape(deviceName) << "\",\"port\":" << httpPort.load() << "}";
      sendHttpResponse(client, 200, "OK", "application/json", js.str());
      closeSock(client);
      return;
    }

    if ((method == "POST" || method == "PUT") && path == "/api/peer/upload") {
      if (contentLength < 0) {
        sendHttpResponse(client, 411, "Length Required", "application/json", "{\"error\":\"Content-Length required\"}");
        closeSock(client);
        return;
      }
      std::string rawName = query.count("name") ? query["name"] : "received-file";
      std::string senderName = query.count("senderName") ? query["senderName"] : "Nearby Device";
      fs::path destDir = getDownloadsLocalShareDir();
      fs::path destPath = resolveUniqueDestPath(destDir, rawName);
      std::ofstream out(destPath, std::ios::binary);
      if (!out) {
        sendHttpResponse(client, 500, "Internal Server Error", "application/json", "{\"error\":\"Cannot open destination\"}");
        closeSock(client);
        return;
      }
      long long remaining = contentLength;
      long long written = 0;
      if (!leftover.empty()) {
        size_t take = static_cast<size_t>(std::min<long long>(remaining, static_cast<long long>(leftover.size())));
        out.write(leftover.data(), static_cast<std::streamsize>(take));
        remaining -= take;
        written += take;
      }
      while (remaining > 0) {
        int toRead = static_cast<int>(std::min<long long>(remaining, sizeof(buf)));
        int n = recv(client, buf, toRead, 0);
        if (n <= 0) break;
        out.write(buf, n);
        remaining -= n;
        written += n;
      }
      out.close();
      if (written != contentLength) {
        std::error_code ec;
        fs::remove(destPath, ec);
        sendHttpResponse(client, 400, "Bad Request", "application/json", "{\"error\":\"Incomplete upload\"}");
        closeSock(client);
        return;
      }
      std::string savedName = destPath.filename().string();
      {
        std::lock_guard<std::mutex> lk(mu_);
        received_.insert(received_.begin(), ReceivedFileRecord{savedName, destPath.string(), senderName, written, nowMs()});
        if (received_.size() > 60) received_.resize(60);
      }
      std::ostringstream js;
      js << "{\"ok\":true,\"savedName\":\"" << jsonEscape(savedName)
         << "\",\"savedPath\":\"" << jsonEscape(destPath.string()) << "\",\"bytes\":" << written << "}";
      sendHttpResponse(client, 200, "OK", "application/json", js.str());
      closeSock(client);
      return;
    }

    if (method == "POST" && path == "/api/peer/chat") {
      std::string body = readBody(32768);
      std::string text = extractJsonString(body, "text");
      if (text.empty()) {
        sendHttpResponse(client, 400, "Bad Request", "application/json", "{\"error\":\"text required\"}");
        closeSock(client);
        return;
      }
      std::string senderName = extractJsonString(body, "senderName");
      if (senderName.empty()) senderName = "Nearby Device";
      std::string id = extractJsonString(body, "id");
      if (id.empty()) id = generateUuid();
      {
        std::lock_guard<std::mutex> lk(mu_);
        chat_.push_back(LocalChatRecord{id, senderName, text, false, nowMs()});
        if (chat_.size() > 150) chat_.erase(chat_.begin());
      }
      sendHttpResponse(client, 200, "OK", "application/json", "{\"ok\":true}");
      closeSock(client);
      return;
    }

    if (method == "GET" && path == "/api/local/state") {
      long long now = nowMs();
      std::lock_guard<std::mutex> lk(mu_);
      for (auto it = peers_.begin(); it != peers_.end();) {
        if (now - it->second.lastSeenMs > 12000) it = peers_.erase(it);
        else ++it;
      }
      std::ostringstream js;
      js << "{\"deviceId\":\"" << jsonEscape(deviceId) << "\","
         << "\"deviceName\":\"" << jsonEscape(deviceName) << "\","
         << "\"os\":\"" << jsonEscape(osName) << "\","
         << "\"lanIp\":\"" << jsonEscape(detectActiveLanIp()) << "\","
         << "\"port\":" << httpPort.load() << ","
         << "\"lanUrl\":\"" << jsonEscape("http://" + detectActiveLanIp() + ":" + std::to_string(httpPort.load())) << "\","
         << "\"peers\":[";
      bool first = true;
      for (const auto& kv : peers_) {
        if (!first) js << ",";
        first = false;
        js << "{\"id\":\"" << jsonEscape(kv.second.id) << "\","
           << "\"name\":\"" << jsonEscape(kv.second.name) << "\","
           << "\"os\":\"" << jsonEscape(kv.second.os) << "\","
           << "\"ip\":\"" << jsonEscape(kv.second.ip) << "\","
           << "\"httpPort\":" << kv.second.httpPort << "}";
      }
      js << "],\"receivedFiles\":[";
      for (size_t i = 0; i < received_.size(); ++i) {
        if (i > 0) js << ",";
        js << "{\"savedName\":\"" << jsonEscape(received_[i].savedName) << "\","
           << "\"savedPath\":\"" << jsonEscape(received_[i].savedPath) << "\","
           << "\"senderName\":\"" << jsonEscape(received_[i].senderName) << "\","
           << "\"fileSize\":" << received_[i].fileSize << "}";
      }
      js << "],\"chatMessages\":[";
      for (size_t i = 0; i < chat_.size(); ++i) {
        if (i > 0) js << ",";
        js << "{\"id\":\"" << jsonEscape(chat_[i].id) << "\","
           << "\"senderName\":\"" << jsonEscape(chat_[i].senderName) << "\","
           << "\"text\":\"" << jsonEscape(chat_[i].text) << "\","
           << "\"mine\":" << (chat_[i].mine ? "true" : "false") << "}";
      }
      js << "]}";
      sendHttpResponse(client, 200, "OK", "application/json", js.str());
      closeSock(client);
      return;
    }

    if (method == "POST" && path == "/api/local/send") {
      std::string ip = query.count("ip") ? query["ip"] : "";
      int port = query.count("port") ? std::atoi(query["port"].c_str()) : 53318;
      std::string name = query.count("name") ? query["name"] : "file";
      long long size = query.count("size") ? std::atoll(query["size"].c_str()) : contentLength;
      if (ip.empty() || size < 0) {
        sendHttpResponse(client, 400, "Bad Request", "application/json", "{\"error\":\"Missing ip or size\"}");
        closeSock(client);
        return;
      }
      SocketHandle peerSock = socket(AF_INET, SOCK_STREAM, 0);
      sockaddr_in addr{};
      addr.sin_family = AF_INET;
      addr.sin_port = htons(static_cast<uint16_t>(port));
      inet_pton(AF_INET, ip.c_str(), &addr.sin_addr);
      if (peerSock == kInvalidSocket || connect(peerSock, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0) {
        closeSock(peerSock);
        sendHttpResponse(client, 502, "Bad Gateway", "application/json", "{\"error\":\"Peer unreachable\"}");
        closeSock(client);
        return;
      }
      std::string curName;
      {
        std::lock_guard<std::mutex> lk(mu_);
        curName = deviceName;
      }
      std::ostringstream req;
      req << "POST /api/peer/upload?name=" << urlEncode(name)
          << "&size=" << size
          << "&senderId=" << urlEncode(deviceId)
          << "&senderName=" << urlEncode(curName)
          << " HTTP/1.1\r\n"
          << "Host: " << ip << ":" << port << "\r\n"
          << "Content-Type: application/octet-stream\r\n"
          << "Content-Length: " << size << "\r\n"
          << "Connection: close\r\n\r\n";
      std::string r = req.str();
      send(peerSock, r.data(), static_cast<int>(r.size()), 0);
      long long rem = size;
      if (!leftover.empty()) {
        size_t take = static_cast<size_t>(std::min<long long>(rem, static_cast<long long>(leftover.size())));
        send(peerSock, leftover.data(), static_cast<int>(take), 0);
        rem -= take;
      }
      while (rem > 0) {
        int n = recv(client, buf, static_cast<int>(std::min<long long>(rem, sizeof(buf))), 0);
        if (n <= 0) break;
        send(peerSock, buf, n, 0);
        rem -= n;
      }
      char respBuf[1024];
      recv(peerSock, respBuf, sizeof(respBuf), 0);
      closeSock(peerSock);
      sendHttpResponse(client, 200, "OK", "application/json", "{\"ok\":true}");
      closeSock(client);
      return;
    }

    if (method == "POST" && path == "/api/local/chat") {
      std::string body = readBody(16384);
      std::string text = extractJsonString(body, "text");
      if (!text.empty()) {
        std::string id = generateUuid();
        std::string curName;
        std::vector<PeerInfo> targets;
        {
          std::lock_guard<std::mutex> lk(mu_);
          curName = deviceName;
          chat_.push_back(LocalChatRecord{id, "You", text, true, nowMs()});
          if (chat_.size() > 150) chat_.erase(chat_.begin());
          for (const auto& kv : peers_) targets.push_back(kv.second);
        }
        std::ostringstream js;
        js << "{\"id\":\"" << jsonEscape(id) << "\","
           << "\"senderId\":\"" << jsonEscape(deviceId) << "\","
           << "\"senderName\":\"" << jsonEscape(curName) << "\","
           << "\"text\":\"" << jsonEscape(text) << "\","
           << "\"createdAt\":" << nowMs() << "}";
        std::string payload = js.str();
        for (const auto& p : targets) {
          postJsonToPeer(p.ip, p.httpPort, "/api/peer/chat", payload);
        }
      }
      sendHttpResponse(client, 200, "OK", "application/json", "{\"ok\":true}");
      closeSock(client);
      return;
    }

    if (method == "POST" && path == "/api/local/rename") {
      std::string body = readBody(4096);
      setDeviceName(extractJsonString(body, "name"));
      sendHttpResponse(client, 200, "OK", "application/json", "{\"ok\":true}");
      closeSock(client);
      return;
    }

    if (method == "POST" && (path == "/api/local/open" || path == "/api/local/reveal")) {
      std::string body = readBody(4096);
      std::string p = extractJsonString(body, "path");
      if (!p.empty()) openNativePath(p, path == "/api/local/reveal");
      sendHttpResponse(client, 200, "OK", "application/json", "{\"ok\":true}");
      closeSock(client);
      return;
    }

    sendHttpResponse(client, 404, "Not Found", "application/json", "{\"error\":\"Not found\"}");
    closeSock(client);
  }

  void runHttpServer() {
    SocketHandle s = socket(AF_INET, SOCK_STREAM, 0);
    if (s == kInvalidSocket) return;
    int opt = 1;
    setsockopt(s, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&opt), sizeof(opt));

    int boundPort = 53318;
    bool bound = false;
    for (int p = 53318; p < 53330; ++p) {
      sockaddr_in addr{};
      addr.sin_family = AF_INET;
      addr.sin_addr.s_addr = INADDR_ANY;
      addr.sin_port = htons(static_cast<uint16_t>(p));
      if (bind(s, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0) {
        boundPort = p;
        bound = true;
        break;
      }
    }
    if (!bound || listen(s, 32) != 0) {
      closeSock(s);
      return;
    }
    httpPort.store(boundPort);
    httpListenSock_ = s;

    while (running.load()) {
      sockaddr_in clientAddr{};
      socklen_t len = sizeof(clientAddr);
      SocketHandle c = accept(s, reinterpret_cast<sockaddr*>(&clientAddr), &len);
      if (c == kInvalidSocket) break;
      std::thread([this, c]() { handleClient(c); }).detach();
    }
  }

  void runUdpBeacon() {
    SocketHandle s = socket(AF_INET, SOCK_DGRAM, 0);
    if (s == kInvalidSocket) return;
    int opt = 1;
    setsockopt(s, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&opt), sizeof(opt));
    setsockopt(s, SOL_SOCKET, SO_BROADCAST, reinterpret_cast<const char*>(&opt), sizeof(opt));

    sockaddr_in bindAddr{};
    bindAddr.sin_family = AF_INET;
    bindAddr.sin_addr.s_addr = INADDR_ANY;
    bindAddr.sin_port = htons(45889);
    if (bind(s, reinterpret_cast<sockaddr*>(&bindAddr), sizeof(bindAddr)) != 0) {
      closeSock(s);
      return;
    }
    udpSock_ = s;

    std::thread rxThread([this, s]() {
      char buf[4096];
      while (running.load()) {
        sockaddr_in from{};
        socklen_t flen = sizeof(from);
        int n = recvfrom(s, buf, sizeof(buf) - 1, 0, reinterpret_cast<sockaddr*>(&from), &flen);
        if (n <= 0) break;
        buf[n] = '\0';
        std::string pkt(buf, n);
        if (extractJsonString(pkt, "app") != "localshare") continue;
        std::string pid = extractJsonString(pkt, "id");
        if (pid.empty() || pid == deviceId) continue;
        char ipStr[INET_ADDRSTRLEN] = {0};
        inet_ntop(AF_INET, &from.sin_addr, ipStr, sizeof(ipStr));
        PeerInfo peer;
        peer.id = pid;
        peer.name = extractJsonString(pkt, "name");
        if (peer.name.empty()) peer.name = "Nearby Device";
        peer.type = extractJsonString(pkt, "type");
        peer.os = extractJsonString(pkt, "os");
        peer.ip = ipStr;
        peer.httpPort = extractJsonInt(pkt, "httpPort", 53318);
        peer.walkiePort = extractJsonInt(pkt, "walkiePort", 45890);
        peer.lastSeenMs = nowMs();
        std::lock_guard<std::mutex> lk(mu_);
        peers_[pid] = peer;
      }
    });

    while (running.load()) {
      std::string curName;
      {
        std::lock_guard<std::mutex> lk(mu_);
        curName = deviceName;
      }
      std::ostringstream pkt;
      pkt << "{\"app\":\"localshare\",\"v\":2,\"id\":\"" << jsonEscape(deviceId)
          << "\",\"name\":\"" << jsonEscape(curName)
          << "\",\"type\":\"desktop\",\"os\":\"" << jsonEscape(osName)
          << "\",\"httpPort\":" << httpPort.load()
          << ",\"walkiePort\":45890}";
      std::string payload = pkt.str();

      sockaddr_in bcast{};
      bcast.sin_family = AF_INET;
      bcast.sin_port = htons(45889);
      bcast.sin_addr.s_addr = INADDR_BROADCAST;
      sendto(s, payload.data(), static_cast<int>(payload.size()), 0,
             reinterpret_cast<sockaddr*>(&bcast), sizeof(bcast));

      for (int i = 0; i < 20 && running.load(); ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
      }
    }

    closeSock(s);
    if (rxThread.joinable()) rxThread.join();
  }
};
