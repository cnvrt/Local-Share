#include "../shared/localshare_core.hpp"
#include <gtk/gtk.h>
#include <webkit2/webkit2.h>
#include <filesystem>
#include <string>

static const char* kCloudUrl = "https://local-share-ten.vercel.app";

static LocalShareCore* g_core = nullptr;
static WebKitWebView* g_webview = nullptr;
static std::string g_activeMode = "cloud";
static std::string g_currentUrl = "https://local-share-ten.vercel.app";

static std::string getLocalUrl() {
  return "http://127.0.0.1:" + std::to_string(g_core->httpPort.load());
}

static void evalJs(const std::string& js) {
  if (!g_webview) return;
  auto* copy = new std::string(js);
  g_idle_add(+[](gpointer data) -> gboolean {
    auto* s = static_cast<std::string*>(data);
    if (g_webview) webkit_web_view_evaluate_javascript(g_webview, s->c_str(), -1, nullptr, nullptr, nullptr, nullptr, nullptr);
    delete s;
    return G_SOURCE_REMOVE;
  }, copy);
}

static void navigateMain(const std::string& url) {
  auto* copy = new std::string(url);
  g_idle_add(+[](gpointer data) -> gboolean {
    auto* u = static_cast<std::string*>(data);
    if (g_webview) webkit_web_view_load_uri(g_webview, u->c_str());
    delete u;
    return G_SOURCE_REMOVE;
  }, copy);
}

static void onScriptMessage(WebKitUserContentManager*, WebKitJavascriptResult* result, gpointer) {
  JSCValue* val = webkit_javascript_result_get_js_value(result);
  if (!jsc_value_is_string(val)) return;
  gchar* raw = jsc_value_to_string(val);
  std::string rawJson(raw ? raw : "");
  g_free(raw);

  std::string reqId = extractJsonString(rawJson, "reqId");
  std::string action = extractJsonString(rawJson, "action");

  auto reply = [reqId](const std::string& payloadJson) {
    if (reqId.empty()) return;
    evalJs("window.__lsNativeResolve && window.__lsNativeResolve(\"" + jsonEscape(reqId) + "\", " + payloadJson + ");");
  };

  if (action == "getServerState") {
    std::thread([reply]() {
      bool online = checkCloudOnline(2200);
      std::ostringstream js;
      js << "{\"activeMode\":\"" << jsonEscape(g_activeMode) << "\","
         << "\"currentUrl\":\"" << jsonEscape(g_currentUrl) << "\","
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
        g_activeMode = "cloud";
        g_currentUrl = kCloudUrl;
        navigateMain(kCloudUrl);
        reply("{\"ok\":true,\"mode\":\"cloud\",\"url\":\"https://local-share-ten.vercel.app\"}");
        return;
      }
      if (mode == "local") {
        std::string lu = getLocalUrl();
        g_activeMode = "local";
        g_currentUrl = lu;
        navigateMain(lu);
        reply("{\"ok\":true,\"mode\":\"local\",\"url\":\"" + jsonEscape(lu) + "\"}");
        return;
      }
      if (mode == "custom") {
        std::string u = customUrl;
        if (u.rfind("http://", 0) != 0 && u.rfind("https://", 0) != 0) u = "http://" + u;
        g_activeMode = "custom";
        g_currentUrl = u;
        navigateMain(u);
        reply("{\"ok\":true,\"mode\":\"custom\",\"url\":\"" + jsonEscape(u) + "\"}");
        return;
      }
      reply("{\"ok\":false,\"error\":\"Unknown server mode.\"}");
    }).detach();
    return;
  }

  if (action == "openFile" || action == "showInFolder") {
    std::string p = extractJsonString(rawJson, "path");
    if (!p.empty()) openNativePath(p, action == "showInFolder");
    reply("true");
  }
}

static gboolean onPermissionRequest(WebKitWebView*, WebKitPermissionRequest* req, gpointer) {
  webkit_permission_request_allow(req);
  return TRUE;
}

static gboolean onLoadFailed(WebKitWebView*, WebKitLoadEvent, gchar*, GError*, gpointer) {
  if (g_activeMode == "cloud") {
    std::string lu = getLocalUrl();
    g_activeMode = "local";
    g_currentUrl = lu;
    navigateMain(lu);
    return TRUE;
  }
  return FALSE;
}

static gboolean onContextMenu(WebKitWebView*, WebKitContextMenu*, GdkEvent*, WebKitHitTestResult*, gpointer) {
  return TRUE;
}

static GtkWidget* onCreateNewWindow(WebKitWebView*, WebKitNavigationAction* action, gpointer) {
  WebKitURIRequest* req = webkit_navigation_action_get_request(action);
  const gchar* uri = req ? webkit_uri_request_get_uri(req) : nullptr;
  if (uri) openNativePath(uri, false);
  return nullptr;
}

static const char* kBridgeScript = R"JS(
(function() {
  if (window.LocalShareDesktop) return;
  const pending = new Map();
  let seq = 1;
  window.__lsNativeResolve = function(id, value) {
    const fn = pending.get(id);
    if (fn) { pending.delete(id); fn(value); }
  };
  function callNative(action, extra) {
    return new Promise((resolve) => {
      const reqId = String(seq++);
      pending.set(reqId, resolve);
      window.webkit.messageHandlers.localshare.postMessage(JSON.stringify(Object.assign({ reqId, action }, extra || {})));
    });
  }
  window.LocalShareDesktop = {
    isDesktopApp: () => true,
    getPlatform: () => 'linux',
    getServerState: () => callNative('getServerState'),
    switchServer: (opts) => callNative('switchServer', opts),
    openFile: (filePath) => callNative('openFile', { path: filePath }),
    showInFolder: (filePath) => callNative('showInFolder', { path: filePath }),
  };
})();
)JS";

int main(int argc, char** argv) {
  gtk_init(&argc, &argv);

  LocalShareCore core;
  g_core = &core;
  core.start();

  GtkWidget* window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
  gtk_window_set_title(GTK_WINDOW(window), "LocalShare");
  gtk_window_set_default_size(GTK_WINDOW(window), 1200, 820);
  gtk_widget_set_size_request(window, 420, 620);

  if (std::filesystem::exists("/usr/share/icons/hicolor/512x512/apps/localshare.png")) {
    gtk_window_set_icon_from_file(GTK_WINDOW(window), "/usr/share/icons/hicolor/512x512/apps/localshare.png", nullptr);
  }

  WebKitUserContentManager* ucm = webkit_user_content_manager_new();
  WebKitUserScript* script = webkit_user_script_new(
      kBridgeScript, WEBKIT_USER_CONTENT_INJECT_ALL_FRAMES,
      WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START, nullptr, nullptr);
  webkit_user_content_manager_add_script(ucm, script);
  webkit_user_script_unref(script);
  webkit_user_content_manager_register_script_message_handler(ucm, "localshare");
  g_signal_connect(ucm, "script-message-received::localshare", G_CALLBACK(onScriptMessage), nullptr);

  g_webview = WEBKIT_WEB_VIEW(webkit_web_view_new_with_user_content_manager(ucm));
  g_signal_connect(g_webview, "permission-request", G_CALLBACK(onPermissionRequest), nullptr);
  g_signal_connect(g_webview, "load-failed", G_CALLBACK(onLoadFailed), nullptr);
  g_signal_connect(g_webview, "context-menu", G_CALLBACK(onContextMenu), nullptr);
  g_signal_connect(g_webview, "create", G_CALLBACK(onCreateNewWindow), nullptr);
  g_signal_connect(window, "destroy", G_CALLBACK(gtk_main_quit), nullptr);

  gtk_container_add(GTK_CONTAINER(window), GTK_WIDGET(g_webview));
  gtk_widget_show_all(window);

  std::thread([]() {
    if (checkCloudOnline(2800)) {
      g_activeMode = "cloud";
      g_currentUrl = kCloudUrl;
      navigateMain(kCloudUrl);
    } else {
      std::string lu = getLocalUrl();
      g_activeMode = "local";
      g_currentUrl = lu;
      navigateMain(lu);
    }
  }).detach();

  gtk_main();
  core.stop();
  return 0;
}
