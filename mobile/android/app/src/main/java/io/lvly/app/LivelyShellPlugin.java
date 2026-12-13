package io.lvly.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 라이블리 셸(www/lively-shell.js)을 웹뷰의 모든 문서 시작 때 넣는다 (#6197).
 *
 * 하는 일은 이것뿐이다. 로그인 · 푸시 등록 · 알림을 눌렀을 때의 이동 같은 판단은 전부 그 스크립트에 있다 —
 * iOS(LivelyBridgeViewController.swift)도 같은 파일을 넣기만 한다. 판단을 Java · Swift 로 두 번 적지 않으려는 구조다.
 * Capacitor 는 이 스크립트를 브리지 스크립트 뒤에, 앱 자체 출처와 allowNavigation 출처에만 넣는다(Bridge.java setAllowedOriginRules).
 */
@CapacitorPlugin(name = "LivelyShell")
public class LivelyShellPlugin extends Plugin {

    @Override
    public void load() {
        getBridge().injectScriptBeforeLoad("lively-shell.js");
    }

    /**
     * 이 빌드에 파이어베이스 설정(google-services.json)이 들어 있나 — 셸이 푸시를 등록하기 전에 묻는다.
     * 없는 빌드에서 등록하면 FirebaseMessaging 이 예외를 던지고 Capacitor 가 그것을 다시 던져 앱이 죽는다.
     * google-services 플러그인이 만드는 google_app_id 자원이 있는지로 본다 — 파이어베이스가 스스로 켜질 때 보는 바로 그 값이다.
     */
    @PluginMethod
    public void pushSupport(PluginCall call) {
        int id = getContext().getResources().getIdentifier("google_app_id", "string", getContext().getPackageName());
        JSObject ret = new JSObject();
        ret.put("ready", id != 0);
        call.resolve(ret);
    }
}
