package io.lvly.app;

import android.annotation.SuppressLint;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.IntentCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 안드로이드 «공유» 에서 라이블리를 골랐을 때의 창 (#6565) — iOS 공유 확장(ShareViewController.swift)과 같은 일을 한다.
 *
 * 받은 파일 · 글 · 주소를 들고 워크스페이스의 공유 화면(`/ui/?share=1`, web/v2/share-sheet.ts — 홈의 시키는 칸 그것)을 띄운다.
 * 사람이 보내면 세션이 열리고 창이 닫힌다. 본 앱 화면(MainActivity)은 열지 않는다.
 * 같은 앱 프로세스의 웹뷰라 로그인 쿠키 · 실행 설정(웹 저장소)은 본 앱과 그대로 같다 — iOS 처럼 옮겨 둘 것이 없다.
 * 파일 바이트는 여기서 올린다(문서가 «이 파일을 이 주소로» 라고 하면) — content:// 주소는 웹 문서가 읽을 수 없다.
 */
public class ShareActivity extends AppCompatActivity {

    private static final class Item {
        final String id, name, type;
        final long size;
        final Uri uri;
        Item(String id, String name, String type, long size, Uri uri) { this.id = id; this.name = name; this.type = type; this.size = size; this.uri = uri; }
    }

    private static final class Upload {
        volatile boolean canceled;
        volatile HttpURLConnection conn;
    }

    private final List<Item> items = new ArrayList<>();
    private final Map<String, Upload> uploads = new ConcurrentHashMap<>();
    //  한 번에 하나씩 올린다 — 홈 첨부와 같은 까닭(큰 파일 여럿이 회선을 나눠 서로 오래 걸린다).
    private final ExecutorService pool = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private String text = "";
    private String host;
    private WebView web;
    private boolean closing;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Uri ws = workspace();
        if (ws == null) {
            Toast.makeText(this, "라이블리 앱에서 먼저 로그인해 주세요.", Toast.LENGTH_LONG).show();
            finish();
            return;
        }
        host = ws.getHost();
        collect(getIntent());

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setUserAgentString(s.getUserAgentString() + " LivelyMobile/" + versionName() + " LivelyShare");
        web.addJavascriptInterface(new Bridge(), "livelyShareAndroid");
        web.setWebViewClient(new WebViewClient() {
            //  워크스페이스 밖으로는 나가지 않는다 — 공유 창은 그 한 장만 쓴다.
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !ours(request.getUrl());
            }
        });
        FrameLayout root = new FrameLayout(this);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        //  화면 끝까지 그리는 안드로이드(15+)에서 상태 표시줄 · 내비 막대 · 자판에 칸이 깔리지 않게 그만큼 비운다.
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets i = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.ime());
            v.setPadding(i.left, i.top, i.right, i.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
        web.loadUrl(ws.buildUpon().clearQuery().fragment(null).appendQueryParameter("share", "1").build().toString());
    }

    /** 본 앱 셸이 기억한 마지막 워크스페이스(Capacitor Preferences «lively.last» — mobile/src/shell/main.mjs KEY.last). */
    private Uri workspace() {
        SharedPreferences p = getSharedPreferences("CapacitorStorage", MODE_PRIVATE);
        String raw = p.getString("lively.last", null);
        if (raw == null) return null;
        try {
            Uri u = Uri.parse(new JSONObject(raw).optString("url", ""));
            return "https".equals(u.getScheme()) && u.getHost() != null ? u : null;
        } catch (JSONException e) {
            return null;
        }
    }

    private boolean ours(Uri u) {
        return u != null && "https".equals(u.getScheme()) && host != null && host.equalsIgnoreCase(u.getHost());
    }

    private String versionName() {
        try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception e) { return "0"; }
    }

    // ── 받은 것 ──────────────────────────────────────────────────────────────────

    private void collect(Intent in) {
        if (in == null) return;
        String action = in.getAction();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri one = IntentCompat.getParcelableExtra(in, Intent.EXTRA_STREAM, Uri.class);
            if (one != null) add(one);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> many = IntentCompat.getParcelableArrayListExtra(in, Intent.EXTRA_STREAM, Uri.class);
            if (many != null) for (Uri u : many) add(u);
        }
        CharSequence t = in.getCharSequenceExtra(Intent.EXTRA_TEXT);
        if (t != null) text = t.toString();
    }

    private void add(Uri u) {
        if (u == null || !ContentResolver.SCHEME_CONTENT.equals(u.getScheme())) return;   // file:// 은 다른 앱이 줄 수 없는 주소다
        String name = null;
        long size = 0;
        try (Cursor c = getContentResolver().query(u, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int ni = c.getColumnIndex(OpenableColumns.DISPLAY_NAME), si = c.getColumnIndex(OpenableColumns.SIZE);
                if (ni >= 0) name = c.getString(ni);
                if (si >= 0 && !c.isNull(si)) size = c.getLong(si);
            }
        } catch (Exception ignored) { /* 이름을 못 읽어도 받는다 */ }
        String type = getContentResolver().getType(u);
        if (name == null || name.isEmpty()) name = u.getLastPathSegment() != null ? u.getLastPathSegment() : "파일";
        items.add(new Item(UUID.randomUUID().toString(), name.replace('/', '_'), type == null ? "" : type, size, u));
    }

    // ── 문서와 주고받기 ─────────────────────────────────────────────────────────

    /** 문서가 부른다(웹뷰의 JS 다리 스레드). 판단은 주 스레드에서. */
    private final class Bridge {
        @JavascriptInterface
        public String payload() {
            try {
                JSONArray files = new JSONArray();
                for (Item it : items) {
                    files.put(new JSONObject().put("id", it.id).put("name", it.name).put("size", it.size).put("type", it.type));
                }
                return new JSONObject().put("files", files).put("text", text).toString();
            } catch (JSONException e) {
                return "{\"files\":[],\"text\":\"\"}";
            }
        }

        @JavascriptInterface
        public void post(String json) {
            main.post(() -> onMessage(json));
        }
    }

    private void onMessage(String json) {
        if (web == null || closing || !ours(Uri.parse(String.valueOf(web.getUrl())))) return;   // 우리 문서가 보낸 것만
        JSONObject m;
        try { m = new JSONObject(json); } catch (JSONException e) { return; }
        String id = m.optString("id", "");
        switch (m.optString("op", "")) {
            case "upload":
                startUpload(id, m.optString("url", ""));
                break;
            case "cancel-upload": {
                Upload up = uploads.remove(id);
                if (up != null) cancel(up);
                break;
            }
            case "sent":
                //  «보냈어요» 를 잠깐 보인 뒤 닫는다.
                main.postDelayed(this::finish, 1100);
                break;
            case "close":
                finish();
                break;
            default:
                break;
        }
    }

    private void startUpload(String id, String url) {
        Item item = null;
        for (Item it : items) if (it.id.equals(id)) item = it;
        if (item == null || uploads.containsKey(id)) return;
        Uri u = Uri.parse(url);
        if (!ours(u) || u.getPath() == null || !u.getPath().startsWith("/api/ui/")) {
            emit(fail(id, "올릴 주소가 이 워크스페이스가 아니에요"));
            return;
        }
        Upload up = new Upload();
        uploads.put(id, up);
        final Item it = item;
        pool.execute(() -> runUpload(it, url, up));
    }

    private void runUpload(Item it, String url, Upload up) {
        if (up.canceled) return;
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            up.conn = c;
            c.setRequestMethod("PUT");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/octet-stream");
            String cookie = CookieManager.getInstance().getCookie(url);   // 본 앱 웹뷰와 같은 쿠키 상자
            if (cookie != null) c.setRequestProperty("Cookie", cookie);
            if (it.size > 0) c.setFixedLengthStreamingMode(it.size); else c.setChunkedStreamingMode(64 * 1024);
            long sent = 0;
            int last = -1;
            byte[] buf = new byte[64 * 1024];
            try (InputStream in = getContentResolver().openInputStream(it.uri); OutputStream out = c.getOutputStream()) {
                if (in == null) throw new IOException("파일을 열지 못했어요");
                int n;
                while ((n = in.read(buf)) > 0) {
                    if (up.canceled) return;
                    out.write(buf, 0, n);
                    sent += n;
                    if (it.size > 0) {
                        int pct = (int) Math.min(100, sent * 100 / it.size);
                        if (pct != last) { last = pct; emit(progress(it.id, pct)); }
                    }
                }
            }
            int status = c.getResponseCode();
            String body = readAll(status >= 400 ? c.getErrorStream() : c.getInputStream());
            if (up.canceled) return;
            if (status >= 200 && status < 300) {
                JSONObject j;
                try { j = new JSONObject(body); } catch (JSONException e) { j = new JSONObject(); }
                emit(new JSONObject().put("id", it.id).put("ok", true).put("body", j));
            } else {
                String why = "";
                try { why = new JSONObject(body).optString("error", ""); } catch (JSONException ignored) { /* 글 응답 */ }
                String msg = status == 401 ? "로그인이 풀렸어요. 라이블리 앱을 한 번 열어 주세요"
                        : status == 413 ? "파일이 너무 커요"
                        : "서버가 받지 않았어요(" + status + ")" + (why.isEmpty() ? "" : " " + why);
                emit(fail(it.id, msg));
            }
        } catch (IOException | JSONException e) {
            if (!up.canceled) emit(fail(it.id, e.getMessage() == null ? "올리지 못했어요" : e.getMessage()));
        } finally {
            if (c != null) c.disconnect();
            uploads.remove(it.id);
        }
    }

    private static String readAll(InputStream in) throws IOException {
        if (in == null) return "";
        try (InputStream s = in) {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = s.read(buf)) > 0) b.write(buf, 0, n);
            return b.toString(StandardCharsets.UTF_8.name());
        }
    }

    private static JSONObject progress(String id, int pct) {
        try { return new JSONObject().put("id", id).put("pct", pct); } catch (JSONException e) { return new JSONObject(); }
    }

    private static JSONObject fail(String id, String msg) {
        try { return new JSONObject().put("id", id).put("ok", false).put("error", msg); } catch (JSONException e) { return new JSONObject(); }
    }

    /** 문서에 알린다 — window 의 'lively:share' 사건(iOS 와 같은 모양). */
    private void emit(JSONObject detail) {
        final String js = "window.dispatchEvent(new CustomEvent('lively:share', { detail: " + detail + " }));";
        main.post(() -> { if (web != null && !closing) web.evaluateJavascript(js, null); });
    }

    /** 올리는 중이면 연결을 끊는다 — 올리기 줄(pool)은 그 일로 막혀 있으니 따로 끊는다. 다음 조각에서 canceled 를 보고도 멈춘다. */
    private void cancel(Upload up) {
        up.canceled = true;
        HttpURLConnection c = up.conn;
        if (c != null) new Thread(c::disconnect).start();
    }

    @Override
    public void finish() {
        closing = true;
        for (Upload up : uploads.values()) cancel(up);
        uploads.clear();
        super.finish();
    }

    @Override
    protected void onDestroy() {
        pool.shutdownNow();
        if (web != null) {
            web.removeJavascriptInterface("livelyShareAndroid");
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
