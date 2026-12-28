package com.vipigorek.lowendlab;

import android.Manifest;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Map;

public final class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String HOME = "https://" + HOST + "/site/";
    private static final int PICK_AUDIO = 1;
    private static final int RECORD_AUDIO = 2;
    private static final Map<String, String> ASSETS = Map.ofEntries(
        Map.entry("index.html", "text/html"),
        Map.entry("styles.css", "text/css"), Map.entry("studio.css", "text/css"), Map.entry("analysis-tools.css", "text/css"), Map.entry("analysis-tools.js", "text/javascript"),
        Map.entry("app.js", "text/javascript"),
        Map.entry("playback.js", "text/javascript"),
        Map.entry("microphone.js", "text/javascript"),
        Map.entry("excursion.js", "text/javascript"),
        Map.entry("audio-worker.js", "text/javascript"),
        Map.entry("vendor/lame.min.js", "text/javascript"),
        Map.entry("favicon.svg", "image/svg+xml"),
        Map.entry("icon-192.png", "image/png"),
        Map.entry("icon-512.png", "image/png"),
        Map.entry("sundown-angle.png", "image/png"),
        Map.entry("speaker.js", "text/javascript"),
        Map.entry("vendor/three.js", "text/javascript"),
        Map.entry("manifest.json", "application/manifest+json")
    );

    private WebView web;
    private ValueCallback<Uri[]> picker;
    private PermissionRequest microphone;
    private final Downloads downloads = new Downloads();

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(10, 13, 11));
        getWindow().getDecorView().setBackgroundColor(Color.rgb(10, 13, 11));
        web.setOnApplyWindowInsetsListener((view, insets) -> {
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                var bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            }
            return insets;
        });
        setContentView(web);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.addJavascriptInterface(downloads, "LowEndAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (isLocal(url) && url.getPath().startsWith("/site/")) {
                    String name = url.getPath().substring("/site/".length());
                    if (name.isEmpty()) name = "index.html";
                    String mime = ASSETS.get(name);
                    if (mime != null) {
                        try {
                            return new WebResourceResponse(mime, mime.startsWith("image/") ? null : "UTF-8",
                                200, "OK", Map.of(
                                    "X-Content-Type-Options", "nosniff",
                                    "Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; "
                                        + "script-src 'self'; worker-src 'self'; media-src 'self' blob:; "
                                        + "object-src 'none'; frame-src 'none'; connect-src 'self' blob:"
                                ), getAssets().open("site/" + name));
                        } catch (IOException ignored) { }
                    }
                }
                return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                    Map.of(), new ByteArrayInputStream(new byte[0]));
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (isLocal(url) && ("/site/".equals(url.getPath()) || "/site/index.html".equals(url.getPath()))) {
                    return false;
                }
                if (request.isForMainFrame() && "https".equals(url.getScheme())) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, url)); }
                    catch (android.content.ActivityNotFoundException ignored) { }
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                    FileChooserParams params) {
                if (picker != null) picker.onReceiveValue(null);
                picker = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.setType("audio/*");
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try { startActivityForResult(intent, PICK_AUDIO); }
                catch (android.content.ActivityNotFoundException error) {
                    picker.onReceiveValue(null);
                    picker = null;
                }
                return true;
            }

            @Override public void onPermissionRequest(PermissionRequest request) {
                if (!isLocal(request.getOrigin())
                        || !Arrays.asList(request.getResources()).contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                        || microphone != null) {
                    request.deny();
                    return;
                }
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
                } else {
                    microphone = request;
                    requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, RECORD_AUDIO);
                }
            }

            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                if (microphone == request) microphone = null;
            }
        });
        web.loadUrl(HOME);
    }

    private static boolean isLocal(Uri url) {
        return "https".equals(url.getScheme()) && HOST.equals(url.getHost()) && url.getPort() == -1;
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent result) {
        super.onActivityResult(requestCode, resultCode, result);
        if (requestCode != PICK_AUDIO || picker == null) return;
        ArrayList<Uri> files = new ArrayList<>();
        if (resultCode == RESULT_OK && result != null) {
            if (result.getClipData() != null) {
                var clip = result.getClipData();
                for (int index = 0; index < clip.getItemCount(); index++) {
                    Uri url = clip.getItemAt(index).getUri();
                    if (url != null && "content".equals(url.getScheme())) files.add(url);
                }
            } else if (result.getData() != null && "content".equals(result.getData().getScheme())) {
                files.add(result.getData());
            }
        }
        var callback = picker;
        picker = null;
        callback.onReceiveValue(files.isEmpty() ? null : files.toArray(new Uri[0]));
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code != RECORD_AUDIO || microphone == null) return;
        PermissionRequest request = microphone;
        microphone = null;
        if (results.length == 1 && results[0] == PackageManager.PERMISSION_GRANTED) {
            request.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
        } else request.deny();
    }

    @Override protected void onDestroy() {
        if (picker != null) picker.onReceiveValue(null);
        if (microphone != null) microphone.deny();
        downloads.finishDownload(false);
        web.removeJavascriptInterface("LowEndAndroid");
        web.destroy();
        super.onDestroy();
    }

    public final class Downloads {
        private Uri uri;
        private OutputStream output;

        @JavascriptInterface public synchronized boolean beginDownload(String filename, String mime) {
            if (uri != null || !("audio/mpeg".equals(mime) || "application/zip".equals(mime))) return false;
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, filename.replaceAll("[/\\\\]", "_"));
            values.put(MediaStore.Downloads.MIME_TYPE, mime);
            values.put(MediaStore.Downloads.RELATIVE_PATH, "Download/LOW END LAB");
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            try {
                uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) return false;
                output = getContentResolver().openOutputStream(uri);
                if (output != null) return true;
            } catch (IOException | RuntimeException ignored) { }
            finishDownload(false);
            return false;
        }

        @JavascriptInterface public synchronized boolean writeDownload(String chunk) {
            if (output == null) return false;
            try {
                output.write(Base64.decode(chunk, Base64.NO_WRAP));
                return true;
            } catch (IOException | RuntimeException error) {
                return false;
            }
        }

        @JavascriptInterface public synchronized boolean finishDownload(boolean save) {
            if (uri == null) return false;
            Uri completed = uri;
            uri = null;
            try {
                if (output != null) output.close();
            } catch (IOException ignored) {
                save = false;
            } finally {
                output = null;
            }
            if (save) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.IS_PENDING, 0);
                try {
                    if (getContentResolver().update(completed, values, null, null) == 1) {
                        runOnUiThread(() -> Toast.makeText(MainActivity.this, "Сохранено в Download/LOW END LAB", Toast.LENGTH_SHORT).show());
                        return true;
                    }
                } catch (RuntimeException ignored) { }
            }
            try { getContentResolver().delete(completed, null, null); }
            catch (RuntimeException ignored) { }
            return false;
        }
    }
}

