package io.lvly.app;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.OutputStream;
import java.util.UUID;

/** 안드로이드 저장 창에서 사용자가 고른 새 문서 하나에만 쓴다. 웹에서 경로나 URI를 받지 않는다. */
@CapacitorPlugin(name = "LivelySave")
public class SaveFilePlugin extends Plugin {
    private boolean picking;
    private Uri document;
    private String id;
    private OutputStream out;

    @PluginMethod
    public synchronized void choose(PluginCall call) {
        if (picking) {
            call.reject("먼저 열린 저장 창에서 파일을 저장하거나 취소해 주세요.");
            return;
        }
        // 웹뷰가 새로 열린 뒤 이전 문서의 전송이 이어지지 않을 수 있다.
        closeDocument();
        String name = call.getString("name", "download").replaceAll("[/\\\\\\p{Cntrl}]", "_");
        String type = call.getString("type", "").split(";", 2)[0].trim();
        if (!type.matches("[a-zA-Z0-9.+_-]+/[a-zA-Z0-9.+_-]+")) type = "application/octet-stream";
        Intent pick = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(type)
            .putExtra(Intent.EXTRA_TITLE, name);
        picking = true;
        getActivity().runOnUiThread(() -> launchPicker(call, pick));
    }

    private synchronized void launchPicker(PluginCall call, Intent pick) {
        try {
            startActivityForResult(call, pick, "chosen");
        } catch (RuntimeException e) {
            picking = false;
            call.reject("안드로이드 파일 저장 창을 열 수 없습니다.");
        }
    }

    @ActivityCallback
    private synchronized void chosen(PluginCall call, ActivityResult result) {
        picking = false;
        if (call == null) return;
        if (result.getResultCode() == Activity.RESULT_CANCELED) {
            call.resolve(new JSObject().put("cancelled", true));
            return;
        }
        Uri uri = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null || !"content".equals(uri.getScheme())) {
            call.reject("선택한 저장 위치를 열 수 없습니다.");
            return;
        }
        document = uri;
        id = UUID.randomUUID().toString();
        call.resolve(new JSObject().put("id", id));
    }

    // Capacitor는 플러그인 호출을 전용 스레드에서 실행한다. 한 번에 한 조각만 메모리에 올린다.
    @PluginMethod
    public synchronized void write(PluginCall call) {
        if (id == null || !id.equals(call.getString("id"))) {
            call.reject("저장 창이 닫혔습니다. 파일을 다시 선택해 주세요.");
            return;
        }
        try {
            String data = call.getString("data", "");
            if (data.length() > 512 * 1024) throw new IOException();
            if (out == null) out = getContext().getContentResolver().openOutputStream(document, "wt");
            if (out == null) throw new IOException();
            out.write(Base64.decode(data, Base64.NO_WRAP));
            if (call.getBoolean("last", false)) {
                out.close();
                out = null;
                closeDocument();
            }
            call.resolve();
        } catch (IOException | RuntimeException e) {
            closeDocument();
            call.reject("선택한 위치에 파일을 쓰지 못했습니다. 저장 공간과 쓰기 권한을 확인해 주세요.");
        }
    }

    @PluginMethod
    public synchronized void cancel(PluginCall call) {
        if (id != null && id.equals(call.getString("id"))) closeDocument();
        call.resolve();
    }

    @Override
    protected synchronized void handleOnDestroy() {
        closeDocument();
    }

    private void closeDocument() {
        if (out != null) {
            try { out.close(); } catch (IOException ignored) { }
        }
        document = null;
        out = null;
        id = null;
    }
}
