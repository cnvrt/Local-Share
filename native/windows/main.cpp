#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif

#include "../shared/localshare_core.hpp"
#include <dwmapi.h>
#include <objbase.h>
#include <shlwapi.h>
#include "WebView2.h"

#include <atomic>
#include <mutex>
#include <string>

static constexpr UINT WM_APP_NAVIGATE = WM_APP + 1;
static constexpr UINT WM_APP_EVAL_JS = WM_APP + 2;
static constexpr UINT WM_APP_TRAY = WM_APP + 3;

static constexpr UINT ID_TRAY_OPEN = 2001;
static constexpr UINT ID_TRAY_CLOUD = 2002;
static constexpr UINT ID_TRAY_LOCAL = 2003;
static constexpr UINT ID_TRAY_DOWNLOADS = 2004;
static constexpr UINT ID_TRAY_QUIT = 2005;

static const wchar_t* kCloudUrl = L"https://local-share-ten.vercel.app";

static HWND g_hwnd = nullptr;
static ICoreWebView2Controller* g_controller = nullptr;
static ICoreWebView2* g_webview = nullptr;
static LocalShareCore* g_core = nullptr;
static std::mutex g_stateMu;
static std::string g_activeMode = "cloud";
static std::string g_currentUrl = "https://local-share-ten.vercel.app";
static NOTIFYICONDATAW g_trayData{};
static bool g_trayAdded = false;

static void setAppState(const std::string& mode, const std::string& url) {
  std::lock_guard<std::mutex> lk(g_stateMu);
  g_activeMode = mode;
  g_currentUrl = url;
}

static std::pair<std::string, std::string> getAppState() {
  std::lock_guard<std::mutex> lk(g_stateMu);
  return {g_activeMode, g_currentUrl};
}

static std::wstring toWide(const std::string& s) {
  if (s.empty()) return L"";
  int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, nullptr, 0);
  std::wstring w(n > 0 ? n - 1 : 0, L'\0');
  if (n > 1) MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, &w[0], n);
  return w;
}

static std::string toUtf8(const wchar_t* ws) {
  if (!ws || !*ws) return "";
  int n = WideCharToMultiByte(CP_UTF8, 0, ws, -1, nullptr, 0, nullptr, nullptr);
  std::string s(n > 0 ? n - 1 : 0, '\0');
  if (n > 1) WideCharToMultiByte(CP_UTF8, 0, ws, -1, &s[0], n, nullptr, nullptr);
  return s;
}

template <typename Interface, typename Fn>
class ComCallback final : public Interface {
public:
  explicit ComCallback(Fn fn) : refCount_(1), fn_(std::move(fn)) {}
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
    if (!ppv) return E_POINTER;
    if (riid == __uuidof(IUnknown) || riid == __uuidof(Interface)) {
      *ppv = static_cast<Interface*>(this);
      AddRef();
      return S_OK;
    }
    *ppv = nullptr;
    return E_NOINTERFACE;
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return ++refCount_; }
  ULONG STDMETHODCALLTYPE Release() override {
    ULONG r = --refCount_;
    if (r == 0) delete this;
    return r;
  }
  HRESULT STDMETHODCALLTYPE Invoke(HRESULT a, ICoreWebView2Environment* b) { return fn_(a, b); }
  HRESULT STDMETHODCALLTYPE Invoke(HRESULT a, ICoreWebView2Controller* b) { return fn_(a, b); }
  HRESULT STDMETHODCALLTYPE Invoke(ICoreWebView2* a, ICoreWebView2WebMessageReceivedEventArgs* b) { return fn_(a, b); }
  HRESULT STDMETHODCALLTYPE Invoke(ICoreWebView2* a, ICoreWebView2NewWindowRequestedEventArgs* b) { return fn_(a, b); }
  HRESULT STDMETHODCALLTYPE Invoke(ICoreWebView2* a, ICoreWebView2PermissionRequestedEventArgs* b) { return fn_(a, b); }
  HRESULT STDMETHODCALLTYPE Invoke(ICoreWebView2* a, ICoreWebView2NavigationCompletedEventArgs* b) { return fn_(a, b); }
private:
  std::atomic<ULONG> refCount_;
  Fn fn_;
};

template <typename Interface, typename Fn>
static Interface* makeCallback(Fn fn) {
  return new ComCallback<Interface, Fn>(std::move(fn));
}

static std::string getLocalUrl() {
  return "http://127.0.0.1:" + std::to_string(g_core->httpPort.load());
}

static void postNavigate(const std::wstring& url) {
  if (!g_hwnd) return;
  auto* str = new std::wstring(url);
  if (!PostMessageW(g_hwnd, WM_APP_NAVIGATE, 0, reinterpret_cast<LPARAM>(str))) {
    delete str;
  }
}

static void postEvalJs(const std::wstring& js) {
  if (!g_hwnd) return;
  auto* str = new std::wstring(js);
  if (!PostMessageW(g_hwnd, WM_APP_EVAL_JS, 0, reinterpret_cast<LPARAM>(str))) {
    delete str;
  }
}

static void switchToCloudAsync() {
  std::thread([]() {
    if (checkCloudOnline(3000)) {
      setAppState("cloud", "https://local-share-ten.vercel.app");
      postNavigate(kCloudUrl);
    } else {
      std::string lu = getLocalUrl();
      setAppState("local", lu);
      postNavigate(toWide(lu));
    }
  }).detach();
}

static void switchToLocal() {
  std::string lu = getLocalUrl();
  setAppState("local", lu);
  postNavigate(toWide(lu));
}

static void handleWebMessage(const std::string& rawJson) {
  std::string reqId = extractJsonString(rawJson, "reqId");
  std::string action = extractJsonString(rawJson, "action");

  // Capture reqId by VALUE so detached threads never read a dangling stack reference.
  auto reply = [reqId](const std::string& payloadJson) {
    if (reqId.empty()) return;
    std::string js = "window.__lsNativeResolve && window.__lsNativeResolve(\"" +
                     jsonEscape(reqId) + "\", " + payloadJson + ");";
    postEvalJs(toWide(js));
  };

  if (action == "getServerState") {
    std::thread([reply]() {
      bool online = checkCloudOnline(2200);
      auto st = getAppState();
      std::ostringstream js;
      js << "{\"activeMode\":\"" << jsonEscape(st.first) << "\","
         << "\"currentUrl\":\"" << jsonEscape(st.second) << "\","
         << "\"cloudUrl\":\"https://local-share-ten.vercel.app\","
         << "\"localUrl\":\"" << jsonEscape(getLocalUrl()) << "\","
         << "\"lanUrl\":\"" << jsonEscape(g_core->getLanUrl()) << "\","
         << "\"online\":" << (online ? "true" : "false") << "}";
      reply(js.str());
    }).detach();
    return;
  }

  if (action == "switchServer") {
    std::string mode = extractJsonString(rawJson, "mode");
    std::string customUrl = extractJsonString(rawJson, "customUrl");
    std::thread([reply, mode, customUrl]() {
      if (mode == "cloud") {
        if (!checkCloudOnline(3000)) {
          reply("{\"ok\":false,\"error\":\"No internet connection. Staying in Local LAN mode.\"}");
          return;
        }
        setAppState("cloud", "https://local-share-ten.vercel.app");
        postNavigate(kCloudUrl);
        reply("{\"ok\":true,\"mode\":\"cloud\",\"url\":\"https://local-share-ten.vercel.app\"}");
        return;
      }
      if (mode == "local") {
        std::string lu = getLocalUrl();
        setAppState("local", lu);
        postNavigate(toWide(lu));
        reply("{\"ok\":true,\"mode\":\"local\",\"url\":\"" + jsonEscape(lu) + "\"}");
        return;
      }
      if (mode == "custom") {
        std::string u = customUrl;
        if (u.rfind("http://", 0) != 0 && u.rfind("https://", 0) != 0) u = "http://" + u;
        setAppState("custom", u);
        postNavigate(toWide(u));
        reply("{\"ok\":true,\"mode\":\"custom\",\"url\":\"" + jsonEscape(u) + "\"}");
        return;
      }
      reply("{\"ok\":false,\"error\":\"Unknown server mode.\"}");
    }).detach();
    return;
  }

  if (action == "openFile") {
    std::string p = extractJsonString(rawJson, "path");
    if (!p.empty()) openNativePath(p, false);
    reply("true");
    return;
  }

  if (action == "showInFolder") {
    std::string p = extractJsonString(rawJson, "path");
    if (!p.empty()) openNativePath(p, true);
    reply("true");
    return;
  }
}

static const wchar_t* kBridgeInitScript = LR"JS(
(function() {
  if (window.LocalShareDesktop) return;
  const pending = new Map();
  let seq = 1;
  window.__lsNativeResolve = function(id, value) {
    const fn = pending.get(id);
    if (fn) {
      pending.delete(id);
      fn(value);
    }
  };
  function callNative(action, extra) {
    return new Promise((resolve) => {
      const reqId = String(seq++);
      pending.set(reqId, resolve);
      window.chrome.webview.postMessage(JSON.stringify(Object.assign({ reqId, action }, extra || {})));
    });
  }
  window.LocalShareDesktop = {
    isDesktopApp: () => true,
    getPlatform: () => 'win32',
    getServerState: () => callNative('getServerState'),
    switchServer: (opts) => callNative('switchServer', opts),
    openFile: (filePath) => callNative('openFile', { path: filePath }),
    showInFolder: (filePath) => callNative('showInFolder', { path: filePath }),
  };
})();
)JS";

static void showTrayMenu(HWND hwnd) {
  POINT pt{};
  GetCursorPos(&pt);
  HMENU menu = CreatePopupMenu();
  if (!menu) return;
  AppendMenuW(menu, MF_STRING, ID_TRAY_OPEN, L"Open LocalShare");
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  AppendMenuW(menu, MF_STRING, ID_TRAY_CLOUD, L"Switch to Cloud Online");
  AppendMenuW(menu, MF_STRING, ID_TRAY_LOCAL, L"Switch to Local Offline LAN");
  AppendMenuW(menu, MF_STRING, ID_TRAY_DOWNLOADS, L"Open Downloads\\LocalShare");
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  AppendMenuW(menu, MF_STRING, ID_TRAY_QUIT, L"Quit LocalShare");
  SetForegroundWindow(hwnd);
  TrackPopupMenu(menu, TPM_RIGHTBUTTON | TPM_BOTTOMALIGN, pt.x, pt.y, 0, hwnd, nullptr);
  PostMessageW(hwnd, WM_NULL, 0, 0);
  DestroyMenu(menu);
}

static LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_SIZE:
      if (g_controller) {
        RECT rc{};
        GetClientRect(hwnd, &rc);
        g_controller->put_Bounds(rc);
      }
      return 0;
    case WM_APP_NAVIGATE: {
      auto* url = reinterpret_cast<std::wstring*>(lParam);
      if (g_webview && url) g_webview->Navigate(url->c_str());
      delete url;
      return 0;
    }
    case WM_APP_EVAL_JS: {
      auto* js = reinterpret_cast<std::wstring*>(lParam);
      if (g_webview && js) g_webview->ExecuteScript(js->c_str(), nullptr);
      delete js;
      return 0;
    }
    case WM_APP_TRAY:
      if (lParam == WM_LBUTTONUP || lParam == WM_LBUTTONDBLCLK) {
        ShowWindow(hwnd, SW_RESTORE);
        SetForegroundWindow(hwnd);
      } else if (lParam == WM_RBUTTONUP) {
        showTrayMenu(hwnd);
      }
      return 0;
    case WM_COMMAND:
      switch (LOWORD(wParam)) {
        case ID_TRAY_OPEN:
          ShowWindow(hwnd, SW_RESTORE);
          SetForegroundWindow(hwnd);
          return 0;
        case ID_TRAY_CLOUD:
          switchToCloudAsync();
          return 0;
        case ID_TRAY_LOCAL:
          switchToLocal();
          return 0;
        case ID_TRAY_DOWNLOADS:
          openNativePath(getDownloadsLocalShareDir().string(), false);
          return 0;
        case ID_TRAY_QUIT:
          DestroyWindow(hwnd);
          return 0;
      }
      return 0;
    case WM_DESTROY:
      if (g_trayAdded) {
        Shell_NotifyIconW(NIM_DELETE, &g_trayData);
        g_trayAdded = false;
      }
      PostQuitMessage(0);
      return 0;
    default:
      return DefWindowProcW(hwnd, msg, wParam, lParam);
  }
}

int WINAPI wWinMain(HINSTANCE hInstance, HINSTANCE, PWSTR, int nCmdShow) {
  HANDLE hMutex = CreateMutexW(nullptr, TRUE, L"LocalShareNativeSingleInstanceMutex");
  if (GetLastError() == ERROR_ALREADY_EXISTS) {
    HWND existing = FindWindowW(L"LocalShareNativeWnd", nullptr);
    if (existing) {
      ShowWindow(existing, SW_RESTORE);
      SetForegroundWindow(existing);
    }
    return 0;
  }

  CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

  LocalShareCore core;
  g_core = &core;
  core.start();

  HICON appIcon = LoadIconW(hInstance, MAKEINTRESOURCEW(101));

  WNDCLASSEXW wc{};
  wc.cbSize = sizeof(wc);
  wc.lpfnWndProc = WndProc;
  wc.hInstance = hInstance;
  wc.hIcon = appIcon;
  wc.hIconSm = appIcon;
  wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  wc.hbrBackground = CreateSolidBrush(RGB(9, 9, 11));
  wc.lpszClassName = L"LocalShareNativeWnd";
  RegisterClassExW(&wc);

  g_hwnd = CreateWindowExW(
      0, L"LocalShareNativeWnd", L"LocalShare",
      WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT, 1200, 820,
      nullptr, nullptr, hInstance, nullptr);

  BOOL dark = TRUE;
  DwmSetWindowAttribute(g_hwnd, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, &dark, sizeof(dark));

  g_trayData.cbSize = sizeof(g_trayData);
  g_trayData.hWnd = g_hwnd;
  g_trayData.uID = 101;
  g_trayData.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP;
  g_trayData.uCallbackMessage = WM_APP_TRAY;
  g_trayData.hIcon = appIcon;
  wcscpy_s(g_trayData.szTip, L"LocalShare");
  g_trayAdded = Shell_NotifyIconW(NIM_ADD, &g_trayData) == TRUE;

  ShowWindow(g_hwnd, nCmdShow);
  UpdateWindow(g_hwnd);

  std::wstring userDataFolder = toWide((getConfigDir() / "WebView2").string());
  CreateCoreWebView2EnvironmentWithOptions(
      nullptr, userDataFolder.c_str(), nullptr,
      makeCallback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
          [](HRESULT envRes, ICoreWebView2Environment* env) -> HRESULT {
            if (FAILED(envRes) || !env) return envRes;
            env->CreateCoreWebView2Controller(
                g_hwnd,
                makeCallback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
                    [](HRESULT ctrlRes, ICoreWebView2Controller* controller) -> HRESULT {
                      if (FAILED(ctrlRes) || !controller) return ctrlRes;
                      g_controller = controller;
                      g_controller->AddRef();
                      g_controller->get_CoreWebView2(&g_webview);

                      ICoreWebView2Controller2* ctrl2 = nullptr;
                      if (SUCCEEDED(g_controller->QueryInterface(IID_ICoreWebView2Controller2, reinterpret_cast<void**>(&ctrl2))) && ctrl2) {
                        ctrl2->put_DefaultBackgroundColor(COREWEBVIEW2_COLOR{255, 9, 9, 11});
                        ctrl2->Release();
                      }

                      RECT rc{};
                      GetClientRect(g_hwnd, &rc);
                      g_controller->put_Bounds(rc);

                      ICoreWebView2Settings* settings = nullptr;
                      if (SUCCEEDED(g_webview->get_Settings(&settings)) && settings) {
                        settings->put_AreDefaultContextMenusEnabled(FALSE);
                        settings->put_AreDevToolsEnabled(FALSE);
                        settings->put_IsStatusBarEnabled(FALSE);
                        settings->put_IsZoomControlEnabled(FALSE);
                        settings->put_IsBuiltInErrorPageEnabled(FALSE);

                        ICoreWebView2Settings3* settings3 = nullptr;
                        if (SUCCEEDED(settings->QueryInterface(IID_ICoreWebView2Settings3, reinterpret_cast<void**>(&settings3))) && settings3) {
                          settings3->put_AreBrowserAcceleratorKeysEnabled(FALSE);
                          settings3->Release();
                        }
                        settings->Release();
                      }

                      g_webview->AddScriptToExecuteOnDocumentCreated(kBridgeInitScript, nullptr);

                      EventRegistrationToken tok{};
                      g_webview->add_WebMessageReceived(
                          makeCallback<ICoreWebView2WebMessageReceivedEventHandler>(
                              [](ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* args) -> HRESULT {
                                LPWSTR msg = nullptr;
                                if (SUCCEEDED(args->TryGetWebMessageAsString(&msg)) && msg) {
                                  handleWebMessage(toUtf8(msg));
                                  CoTaskMemFree(msg);
                                }
                                return S_OK;
                              }),
                          &tok);

                      g_webview->add_PermissionRequested(
                          makeCallback<ICoreWebView2PermissionRequestedEventHandler>(
                              [](ICoreWebView2*, ICoreWebView2PermissionRequestedEventArgs* args) -> HRESULT {
                                COREWEBVIEW2_PERMISSION_KIND kind{};
                                if (SUCCEEDED(args->get_PermissionKind(&kind)) &&
                                    (kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE ||
                                     kind == COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ)) {
                                  args->put_State(COREWEBVIEW2_PERMISSION_STATE_ALLOW);
                                }
                                return S_OK;
                              }),
                          &tok);

                      g_webview->add_NewWindowRequested(
                          makeCallback<ICoreWebView2NewWindowRequestedEventHandler>(
                              [](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) -> HRESULT {
                                LPWSTR uri = nullptr;
                                if (SUCCEEDED(args->get_Uri(&uri)) && uri) {
                                  std::wstring u(uri);
                                  if (u.rfind(kCloudUrl, 0) != 0 && u.rfind(L"http://127.0.0.1:", 0) != 0) {
                                    args->put_Handled(TRUE);
                                    ShellExecuteW(nullptr, L"open", u.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
                                  }
                                  CoTaskMemFree(uri);
                                }
                                return S_OK;
                              }),
                          &tok);

                      g_webview->add_NavigationCompleted(
                          makeCallback<ICoreWebView2NavigationCompletedEventHandler>(
                              [](ICoreWebView2*, ICoreWebView2NavigationCompletedEventArgs* args) -> HRESULT {
                                BOOL ok = FALSE;
                                if (SUCCEEDED(args->get_IsSuccess(&ok)) && !ok && getAppState().first == "cloud") {
                                  switchToLocal();
                                }
                                return S_OK;
                              }),
                          &tok);

                      switchToCloudAsync();
                      return S_OK;
                    }));
            return S_OK;
          }));

  MSG msg{};
  while (GetMessageW(&msg, nullptr, 0, 0)) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }

  if (g_webview) g_webview->Release();
  if (g_controller) g_controller->Release();
  core.stop();
  CoUninitialize();
  if (hMutex) CloseHandle(hMutex);
  return 0;
}
