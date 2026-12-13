package io.lvly.mobile;

import com.getcapacitor.Plugin;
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
}
