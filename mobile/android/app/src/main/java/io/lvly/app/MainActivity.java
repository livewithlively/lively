package io.lvly.app;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // 셸 주입 플러그인은 브리지가 서기 **전에** 등록해야 한다 — 브리지는 서면서 플러그인의 load() 를 부르고,
        //  그 load() 안에서만 «문서 시작 때 넣을 스크립트» 를 받는다(그 뒤엔 Capacitor 가 받지 않는다).
        registerPlugin(LivelyShellPlugin.class);
        registerPlugin(SaveFilePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
