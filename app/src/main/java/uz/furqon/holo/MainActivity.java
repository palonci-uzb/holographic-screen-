package uz.furqon.holo;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Runs the Holographic Screen web app (assets/www) inside a WebView, fully offline.
 * Every request to the fake https host is answered from the APK's assets, so ES modules,
 * workers, wasm and getUserMedia (needs a secure context) all behave like on a real site.
 */
public class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final int REQ_PERMS = 7;

    private WebView web;
    private PermissionRequest pending;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        setContentView(web);
        immersive();

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        WebView.setWebContentsDebuggingEnabled(true); // chrome://inspect on a PC shows the console

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                return serve(r.getUrl());
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest req) {
                runOnUiThread(() -> handlePageRequest(req));
            }
        });

        ensureRuntimePermissions();
        web.loadUrl("https://" + HOST + "/index.html");
    }

    // ---- permissions -------------------------------------------------------------------------

    private boolean has(String p) {
        return checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED;
    }

    private void ensureRuntimePermissions() {
        List<String> need = new ArrayList<>();
        if (!has(Manifest.permission.CAMERA)) need.add(Manifest.permission.CAMERA);
        if (!has(Manifest.permission.RECORD_AUDIO)) need.add(Manifest.permission.RECORD_AUDIO);
        if (!need.isEmpty()) requestPermissions(need.toArray(new String[0]), REQ_PERMS);
    }

    private boolean asked = false;

    private void handlePageRequest(PermissionRequest req) {
        if (!HOST.equals(req.getOrigin().getHost())) { req.deny(); return; }
        if (!asked && (!has(Manifest.permission.CAMERA))) {
            pending = req; // the system dialog is still open; answer when it closes
            return;
        }
        grant(req);
    }

    private void grant(PermissionRequest req) {
        List<String> ok = new ArrayList<>();
        for (String r : req.getResources()) {
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r) && has(Manifest.permission.CAMERA)) ok.add(r);
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r) && has(Manifest.permission.RECORD_AUDIO)) ok.add(r);
        }
        if (ok.isEmpty()) req.deny(); else req.grant(ok.toArray(new String[0]));
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        asked = true;
        if (pending != null) {
            PermissionRequest p = pending;
            pending = null;
            grant(p);
        }
    }

    // ---- offline "server" --------------------------------------------------------------------

    private WebResourceResponse serve(Uri u) {
        if (!HOST.equals(u.getHost())) return reply(403, "text/plain", new byte[0]); // stays offline
        String path = u.getPath();
        if (path == null || path.equals("/")) path = "/index.html";
        path = path.substring(1);
        if (path.contains("..")) return reply(403, "text/plain", new byte[0]);
        InputStream in;
        try {
            in = getAssets().open("www/" + path, android.content.res.AssetManager.ACCESS_STREAMING);
        } catch (IOException e) {
            return reply(404, "text/plain", ("not found: " + path).getBytes(StandardCharsets.UTF_8));
        }
        String mime = mimeOf(path);
        boolean text = mime.startsWith("text/") || mime.contains("javascript") || mime.contains("json");
        try {
            if (path.equals("index.html")) {
                String html = new String(readAll(in), StandardCharsets.UTF_8)
                        .replace("<head>", "<head><script src=\"/android-shim.js\"></script>");
                in.close();
                return reply(200, mime, html.getBytes(StandardCharsets.UTF_8));
            }
        } catch (IOException e) {
            return reply(500, "text/plain", new byte[0]);
        }
        // Big files (cache/*.bin) are streamed, not copied into memory.
        Map<String, String> h = new HashMap<>();
        h.put("Access-Control-Allow-Origin", "*");
        return new WebResourceResponse(mime, text ? "utf-8" : null, 200, "OK", h, in);
    }

    private WebResourceResponse reply(int code, String mime, byte[] body) {
        Map<String, String> h = new HashMap<>();
        h.put("Access-Control-Allow-Origin", "*");
        return new WebResourceResponse(mime, "utf-8", code, code == 200 ? "OK" : "Error", h, new ByteArrayInputStream(body));
    }

    private static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[65536];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        return out.toByteArray();
    }

    private static String mimeOf(String p) {
        String x = p.substring(p.lastIndexOf('.') + 1).toLowerCase();
        switch (x) {
            case "html": return "text/html";
            case "js": case "mjs": return "text/javascript";
            case "json": return "application/json";
            case "css": return "text/css";
            case "wasm": return "application/wasm";
            case "wav": return "audio/wav";
            case "png": return "image/png";
            case "jpg": case "jpeg": return "image/jpeg";
            case "svg": return "image/svg+xml";
            default: return "application/octet-stream";
        }
    }

    // ---- window ------------------------------------------------------------------------------

    private void immersive() {
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    @Override
    public void onWindowFocusChanged(boolean f) {
        super.onWindowFocusChanged(f);
        if (f) immersive();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        // Back = Esc in the app (puts a picked part back).
        web.evaluateJavascript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))", null);
    }

    @Override protected void onPause() { super.onPause(); web.onPause(); }
    @Override protected void onResume() { super.onResume(); web.onResume(); }
    @Override protected void onDestroy() { web.destroy(); super.onDestroy(); }
}
