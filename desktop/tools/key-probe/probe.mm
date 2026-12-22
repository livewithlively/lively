// 하네스 자기 창에만 맥 키 사건을 보내고 상태를 읽는 탐침 (#6721). 시스템 전체 입력(CGEventPost)을 쓰지 않아 권한이 필요 없고 다른 앱에 닿지 않는다.
#import <Cocoa/Cocoa.h>
#import <Carbon/Carbon.h>
#import <objc/runtime.h>
#include <node_api.h>
#include <string>

static NSView* findView(NSView* v) {
  if ([NSStringFromClass([v class]) isEqualToString:@"RenderWidgetHostViewCocoa"]) return v;
  for (NSView* s in v.subviews) { NSView* r = findView(s); if (r) return r; }
  return nil;
}
static NSWindow* target() {
  for (NSWindow* w in [NSApp windows]) if ([w.title isEqualToString:@"key-probe"] && w.contentView) return w;
  return nil;
}
static napi_value Str(napi_env env, NSString* s) { napi_value r; napi_create_string_utf8(env, s.UTF8String, NAPI_AUTO_LENGTH, &r); return r; }

static napi_value State(napi_env env, napi_callback_info) {
  NSWindow* w = target(); NSView* v = w ? findView(w.contentView.superview ?: w.contentView) : nil;
  int type = -1; Ivar iv = v ? class_getInstanceVariable([v class], "_textInputType") : NULL;
  if (iv) type = *(int*)((char*)(__bridge void*)v + ivar_getOffset(iv));
  NSString* src = @""; TISInputSourceRef cur = TISCopyCurrentKeyboardInputSource();
  if (cur) { src = (__bridge NSString*)TISGetInputSourceProperty(cur, kTISPropertyInputSourceID) ?: @""; CFRelease(cur); }
  NSDictionary* d = @{ @"first": w ? (NSStringFromClass([w.firstResponder class]) ?: @"") : @"", @"tit": @(type), @"ctx": @(v && [v inputContext] != nil),
    @"key": @(w.isKeyWindow), @"active": @([NSApp isActive]), @"occVisible": @((w.occlusionState & NSWindowOcclusionStateVisible) != 0), @"src": src };
  return Str(env, [[NSString alloc] initWithData:[NSJSONSerialization dataWithJSONObject:d options:0 error:nil] encoding:NSUTF8StringEncoding]);
}
static napi_value Key(napi_env env, napi_callback_info info) {
  size_t n = 2; napi_value a[2]; napi_get_cb_info(env, info, &n, a, NULL, NULL);
  char ch[16]; size_t len = 0; napi_get_value_string_utf8(env, a[0], ch, sizeof ch, &len); int32_t code = 0; napi_get_value_int32(env, a[1], &code);
  NSString* s = [NSString stringWithUTF8String:ch]; NSWindow* w = target(); if (!w) return Str(env, @"no-window");
  for (NSNumber* t in @[ @(NSEventTypeKeyDown), @(NSEventTypeKeyUp) ]) {
    NSEvent* e = [NSEvent keyEventWithType:(NSEventType)t.unsignedIntegerValue location:NSZeroPoint modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
      windowNumber:w.windowNumber context:nil characters:s charactersIgnoringModifiers:s isARepeat:NO keyCode:(unsigned short)code];
    [w sendEvent:e];
  }
  return Str(env, @"sent");
}
static napi_value First(napi_env env, napi_callback_info) {   // 진짜 누르기가 하는 일 — 웹 화면을 첫 응답자로
  NSWindow* w = target(); NSView* v = w ? findView(w.contentView.superview ?: w.contentView) : nil;
  return Str(env, v && [w makeFirstResponder:v] ? @"ok" : @"no");
}
static napi_value Init(napi_env env, napi_value exports) {
  struct { const char* n; napi_callback f; } fs[] = { { "state", State }, { "key", Key }, { "first", First } };
  for (auto& x : fs) { napi_value fn; napi_create_function(env, x.n, NAPI_AUTO_LENGTH, x.f, NULL, &fn); napi_set_named_property(env, exports, x.n, fn); }
  return exports;
}
NAPI_MODULE(probe, Init)
