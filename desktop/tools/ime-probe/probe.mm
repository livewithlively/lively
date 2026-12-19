// 읽기 전용 탐침 (#6595) — 이 프로세스(하네스) 창의 RenderWidgetHostViewCocoa 가 지금 입력기 연결을 갖고 있는지 읽는다. 사건을 넣지 않는다.
//  Chromium 은 입력 종류가 «없음»(0)이면 -inputContext 로 nil 을 돌려준다(content/app_shim_remote_cocoa/render_widget_host_view_cocoa.mm) —
//  그때 키는 맥 입력기를 거치지 않고 자판 배열의 글자가 그대로 들어간다(두벌식이면 낱자모).
#import <Cocoa/Cocoa.h>
#import <Carbon/Carbon.h>
#import <objc/runtime.h>
#include <node_api.h>

static void findViews(NSView* v, NSMutableArray* out) {
  if ([NSStringFromClass([v class]) isEqualToString:@"RenderWidgetHostViewCocoa"]) [out addObject:v];
  for (NSView* s in v.subviews) findViews(s, out);
}

static napi_value State(napi_env env, napi_callback_info info) {
  NSMutableArray* arr = [NSMutableArray array];
  for (NSWindow* w in [NSApp windows]) {
    NSMutableArray* views = [NSMutableArray array];
    NSView* root = w.contentView.superview ?: w.contentView;
    if (root) findViews(root, views);
    for (NSView* v in views) {
      int type = -1;
      Ivar iv = class_getInstanceVariable([v class], "_textInputType");
      if (iv) type = *(int*)((char*)(__bridge void*)v + ivar_getOffset(iv));
      [arr addObject:@{
        @"key": @(w.isKeyWindow),
        @"firstResponder": NSStringFromClass([w.firstResponder class]) ?: @"",
        @"hasInputContext": @([v inputContext] != nil),
        @"textInputType": @(type),
      }];
    }
  }
  NSString* src = @"";
  TISInputSourceRef cur = TISCopyCurrentKeyboardInputSource();
  if (cur) { src = (__bridge NSString*)TISGetInputSourceProperty(cur, kTISPropertyInputSourceID) ?: @""; CFRelease(cur); }
  NSDictionary* out = @{ @"appActive": @([NSApp isActive]), @"inputSource": src, @"views": arr };
  NSData* d = [NSJSONSerialization dataWithJSONObject:out options:0 error:nil];
  NSString* s = [[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding];
  napi_value r; napi_create_string_utf8(env, s.UTF8String, NAPI_AUTO_LENGTH, &r); return r;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_value fn; napi_create_function(env, "state", NAPI_AUTO_LENGTH, State, NULL, &fn);
  napi_set_named_property(env, exports, "state", fn);
  return exports;
}
NAPI_MODULE(probe, Init)
