#!/usr/bin/env python3
"""Compile/run actual candidate bytecode probes with narrow framework effects stubbed. No device calls."""
import argparse, os, pathlib, subprocess, tempfile
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--navigation-only', action='store_true', help='Run the isolated HOLOC-145 Activity input probe only')
parser.add_argument('--navigation-join', action='store_true', help='Join actual Activity scripts and hosted page using isolated fake effects')
parser.add_argument('--cold-only', action='store_true', help='Run the real-host permission cold TTS admission probe only')
parser.add_argument('--grant-cues-only', action='store_true', help='Run the independent permission grant reset/focus/expiry probes only')
parser.add_argument('--classes-dir', type=pathlib.Path, help='Use a separate compiled-classes copy (e.g. for mutation testing)')
args = parser.parse_args()
root = pathlib.Path(__file__).resolve().parents[3]
scratch = pathlib.Path(os.environ['TMPDIR']).resolve()
if 'holocene-pm/cache/scratch' not in str(scratch):
    raise SystemExit('TMPDIR must be profile scratch, never /tmp')
work = pathlib.Path(tempfile.mkdtemp(prefix='native-boundaries-', dir=scratch))
stubs = {
'android/os/SystemClock.java': 'package android.os; public final class SystemClock { public static long now=1000; public static boolean advance; public static long elapsedRealtime(){long t=now;if(advance)now++;return t;} public static long uptimeMillis(){return now;} }',
'android/os/Looper.java': 'package android.os; public class Looper { private static final Looper MAIN=new Looper(); public static Looper getMainLooper(){return MAIN;} public static Looper myLooper(){return MAIN;} }',
'android/os/Build.java': 'package android.os; public class Build {public static String HARDWARE="fixture";}',
'android/content/Context.java': 'package android.content; public class Context {public final android.media.AudioManager fixtureAudio=new android.media.AudioManager(); public Context getApplicationContext(){return this;} public <T> T getSystemService(Class<T> c){return c.cast(fixtureAudio);} public java.io.File getCacheDir(){return new java.io.File(System.getenv("TMPDIR"));}}',
'android/content/ContextWrapper.java': 'package android.content; public class ContextWrapper extends Context {public ContextWrapper(Context base){}}',
'android/os/Handler.java': 'package android.os; public class Handler { public Handler(){} public Handler(Looper l){} public boolean queued=false; public final java.util.List<Runnable> posted=new java.util.ArrayList<>(),delayed=new java.util.ArrayList<>(); public boolean post(Runnable r){if(queued)posted.add(r);else r.run();return true;} public void drain(){int n=0;while(!posted.isEmpty()){if(++n>100)throw new AssertionError("post loop");posted.remove(0).run();}} public boolean postDelayed(Runnable r,long ms){delayed.add(r);return true;} public void removeCallbacks(Runnable r){posted.remove(r);delayed.remove(r);} public void removeCallbacksAndMessages(Object t){posted.clear();delayed.clear();} }',
'android/util/Log.java': 'package android.util; public class Log {public static final java.util.List<String> lines=new java.util.ArrayList<>(); public static int i(String t,String m){lines.add(m);return 0;} public static int w(String t,String m){return 0;} }',
'android/app/Activity.java': 'package android.app; public class Activity extends android.content.ContextWrapper { public Activity(){super(null);} public int permission=-1,requests=0,requestCode,permissionReads=0; protected void onResume(){} protected void onPause(){} protected void onStop(){} public boolean finishing,changing; public boolean isFinishing(){return finishing;} public boolean isChangingConfigurations(){return changing;} public void onRequestPermissionsResult(int c,String[] p,int[] g){} public android.content.pm.PackageManager getPackageManager(){return new android.content.pm.PackageManager();} public java.util.List<Runnable> ui=new java.util.ArrayList<>(); public boolean deferUi; public void runOnUiThread(Runnable r){if(deferUi)ui.add(r);else r.run();} public android.content.Context getApplicationContext(){return this;} public java.io.File getCacheDir(){return new java.io.File(System.getenv("TMPDIR"));} public android.view.View getCurrentFocus(){return null;} public int checkSelfPermission(String p){permissionReads++;return permission;} public void requestPermissions(String[] p,int code){requests++;requestCode=code;} }',
'android/media/MediaRecorder.java': """package android.media; public class MediaRecorder {
 public interface OnInfoListener { void onInfo(MediaRecorder r,int what,int extra); }
 public OnInfoListener listener; public static MediaRecorder latest; public boolean stopped,released; public String path;
 public MediaRecorder(){latest=this;} public MediaRecorder(android.content.Context c){latest=this;}
 public void setOnInfoListener(OnInfoListener l){listener=l;} public void limit(){listener.onInfo(this,800,0);}
 public void setAudioSource(int x){} public void setOutputFormat(int x){} public void setAudioEncoder(int x){} public void setAudioChannels(int x){} public void setAudioSamplingRate(int x){} public void setAudioEncodingBitRate(int x){} public void setMaxDuration(int x){} public void setOutputFile(String x){path=x;} public void prepare(){} public void start(){} public int getMaxAmplitude(){return 8192;}
 public void stop(){stopped=true;if(path!=null)try{java.nio.file.Files.writeString(java.nio.file.Path.of(path),"fixture-ogg");}catch(Exception e){throw new RuntimeException(e);}} public void release(){released=true;}
 }""",
'android/content/pm/PackageManager.java': 'package android.content.pm; public class PackageManager {public boolean hasSystemFeature(String feature){return true;} public InstallSourceInfo getInstallSourceInfo(String p){return null;}}',
'android/widget/TextView.java': 'package android.widget; public class TextView extends android.view.View {public TextView(){} public TextView(android.content.Context c){} public CharSequence text; public void setText(CharSequence t){text=t;} public CharSequence getText(){return text;} public void setTextSize(float f){} public void setTypeface(android.graphics.Typeface t){} public void setGravity(int n){} public void setTextColor(int n){} public void setPadding(int a,int b,int c,int d){}}',
'android/net/Uri.java': 'package android.net; public class Uri {public String toString(){return "https://agent-pad.delo.sh/";}}',
'android/webkit/PermissionRequest.java': 'package android.webkit; public class PermissionRequest {public android.net.Uri getOrigin(){return new android.net.Uri();} public String[] getResources(){return new String[]{"android.webkit.resource.AUDIO_CAPTURE"};} public boolean denied,granted; public void deny(){denied=true;} public void grant(String[] r){granted=true;}}',
'android/content/Intent.java': 'package android.content; public class Intent {public static final String EXTRA_KEY_EVENT="android.intent.extra.KEY_EVENT"; private Object extra; public Intent putExtra(String k,android.view.KeyEvent e){extra=e;return this;} public <T extends android.os.Parcelable> T getParcelableExtra(String k){return (T)extra;} }',
'android/media/session/MediaSession.java': 'package android.media.session; public class MediaSession {public static MediaSession latest; public Callback callback; public MediaSession(android.content.Context c,String s){latest=this;} public void setCallback(Callback c,android.os.Handler h){callback=c;} public void setPlaybackState(PlaybackState p){} public void setActive(boolean b){} public boolean isActive(){return true;} public void release(){} public static class Callback {public boolean onMediaButtonEvent(android.content.Intent i){return false;} public void onPlay(){} public void onPause(){} public void onSkipToNext(){} public void onSkipToPrevious(){} public void onFastForward(){} public void onRewind(){} public void onStop(){}}}',
'android/media/session/PlaybackState.java': 'package android.media.session; public class PlaybackState {public static class Builder {public Builder setActions(long n){return this;} public Builder setState(int n,long p,float s){return this;} public PlaybackState build(){return new PlaybackState();}}}',
'android/view/InputDevice.java': 'package android.view; public class InputDevice {public static InputDevice getDevice(int id){return null;} public String getName(){return "fixture";}}',
'android/os/Parcelable.java': 'package android.os; public interface Parcelable {}',
'android/view/KeyEvent.java': 'package android.view; public class KeyEvent implements android.os.Parcelable {public static final int ACTION_DOWN=0,ACTION_UP=1; private int action,code,repeat; public KeyEvent(int a,int c,int r){action=a;code=c;repeat=r;} public int getAction(){return action;} public int getKeyCode(){return code;} public int getRepeatCount(){return repeat;} public int getScanCode(){return 0;} public int getSource(){return 0;} public int getDeviceId(){return 0;} public int getFlags(){return 0;} public boolean isLongPress(){return repeat>0;} public android.view.InputDevice getDevice(){return null;} public static String keyCodeToString(int c){return "KEY_"+c;} }',
'android/car/drivingstate/CarUxRestrictions.java': 'package android.car.drivingstate; public class CarUxRestrictions {public static final int UX_RESTRICTIONS_BASELINE=0; public boolean restricted; public int mask,maxLength; public CarUxRestrictions(boolean r,int m){restricted=r;mask=m;} public boolean isRequiresDistractionOptimization(){return restricted;} public int getActiveRestrictions(){return mask;} public int getMaxRestrictedStringLength(){return maxLength;} public int getMaxCumulativeContentItems(){return 0;} public int getMaxContentDepth(){return 0;}}',
'android/graphics/Color.java': 'package android.graphics; public class Color {public static int rgb(int r,int g,int b){return 0;}}',
'android/view/ViewParent.java': 'package android.view; public interface ViewParent {}',
'android/view/View.java': 'package android.view; public class View {public interface OnClickListener {void onClick(View v);} public static final int VISIBLE=0,GONE=8; public void setVisibility(int v){} public ViewParent getParent(){return null;} }',
'android/view/ViewGroup.java': 'package android.view; public class ViewGroup extends View implements ViewParent {public void removeAllViews(){} public void removeView(View v){} public void addView(View v){} public void addView(View v,LayoutParams p){} public static class LayoutParams {public static final int MATCH_PARENT=-1; public LayoutParams(int w,int h){}}}',
'android/widget/FrameLayout.java': 'package android.widget; public class FrameLayout extends android.view.ViewGroup {public android.view.View getChildAt(int i){return null;} public static class LayoutParams extends android.view.ViewGroup.LayoutParams {public LayoutParams(int w,int h){super(w,h);}}}',
'android/widget/LinearLayout.java': 'package android.widget; public class LinearLayout extends android.view.ViewGroup {public LinearLayout(android.content.Context c){} public void setOrientation(int n){} public void setGravity(int n){} public void setPadding(int a,int b,int c,int d){} public void setBackgroundColor(int c){}}',
'android/widget/Button.java': 'package android.widget; public class Button extends TextView {public Button(android.content.Context c){super(c);} public void setAllCaps(boolean b){} public void setMinHeight(int n){} public void setOnClickListener(android.view.View.OnClickListener x){}}',
'android/webkit/WebView.java': 'package android.webkit; public class WebView extends android.view.ViewGroup {public java.util.List<String> scripts=new java.util.ArrayList<>(); public void onResume(){} public void onPause(){} public void resumeTimers(){} public void stopLoading(){} public void loadUrl(String s){} public void destroy(){} public String getUrl(){return "https://agent-pad.delo.sh/";} public void evaluateJavascript(String s,ValueCallback<String> c){scripts.add(s);} }',
'android/util/Base64.java': 'package android.util; public class Base64 {public static byte[] decode(String s,int f){return java.util.Base64.getMimeDecoder().decode(s);} public static String encodeToString(byte[] b,int f){return java.util.Base64.getEncoder().encodeToString(b);} }',
'android/media/AudioAttributes.java': 'package android.media; public class AudioAttributes { public static class Builder {public Builder setUsage(int x){return this;} public Builder setContentType(int x){return this;} public AudioAttributes build(){return new AudioAttributes();}} }',
'android/speech/SpeechRecognizer.java': 'package android.speech; public class SpeechRecognizer { public boolean cancelled,destroyed,listening; public static boolean isRecognitionAvailable(android.content.Context c){return true;} public static SpeechRecognizer createSpeechRecognizer(android.content.Context c){return new SpeechRecognizer();} public void cancel(){cancelled=true;} public void destroy(){destroyed=true;} public void setRecognitionListener(RecognitionListener r){} public void startListening(android.content.Intent i){listening=true;} public void stopListening(){} }',
'android/media/AudioManager.java': 'package android.media; public class AudioManager {public interface OnAudioFocusChangeListener {void onAudioFocusChange(int c);} public int requestResult=1,requests; public boolean isMusicActive(){return false;} public int requestAudioFocus(AudioFocusRequest r){requests++;return requestResult;} public int abandonAudioFocusRequest(AudioFocusRequest r){return 1;} }',
'android/media/AudioFocusRequest.java': 'package android.media; public class AudioFocusRequest { public static class Builder { public Builder(int g){} public Builder setAudioAttributes(AudioAttributes a){return this;} public Builder setOnAudioFocusChangeListener(AudioManager.OnAudioFocusChangeListener l,android.os.Handler h){return this;} public AudioFocusRequest build(){return new AudioFocusRequest();} } }',
'android/speech/tts/TextToSpeech.java': 'package android.speech.tts; public class TextToSpeech {public interface OnInitListener {void onInit(int status);} public static TextToSpeech latest; public OnInitListener init; public android.speech.tts.UtteranceProgressListener listener; public final java.util.List<String> spoken=new java.util.ArrayList<>(); public boolean stopped,speaking=true; public TextToSpeech(){latest=this;} public TextToSpeech(android.content.Context c,OnInitListener l){latest=this;init=l;} public void initialized(){init.onInit(0);} public int setLanguage(java.util.Locale l){return 0;} public int setAudioAttributes(android.media.AudioAttributes a){return 0;} public int setOnUtteranceProgressListener(android.speech.tts.UtteranceProgressListener l){listener=l;return 0;} public int speak(CharSequence t,int q,android.os.Bundle b,String id){spoken.add(t.toString());return 0;} public boolean isSpeaking(){return speaking;} public int stop(){stopped=true;return 0;} public void shutdown(){} }',
'android/speech/tts/UtteranceProgressListener.java': 'package android.speech.tts; public abstract class UtteranceProgressListener {public abstract void onStart(String id); public abstract void onDone(String id); public abstract void onError(String id); public void onStop(String id,boolean interrupted){} }',
'org/json/JSONObject.java': 'package org.json; public class JSONObject {public static String quote(String s){return "\\\""+s+"\\\"";} public JSONObject put(String k,Object v){return this;} public JSONObject put(String k,int v){return this;} public JSONObject put(String k,long v){return this;} }',
}
if args.navigation_only or args.navigation_join:
    # Framework effects ONLY. Activity, menu, pad bridge, SpeechHost and page handlers stay real.
    # The pre-existing full boundary suite's framework fixture is unchanged.
    stubs.update({
    'android/car/Car.java': '''package android.car; public class Car {
      public interface CarServiceLifecycleListener {void onLifecycleChanged(Car car,boolean ready);}
      public static Car createCar(android.content.Context c,android.os.Handler h,long t,CarServiceLifecycleListener l){Car car=new Car();l.onLifecycleChanged(car,true);return car;}
      public Object getCarManager(String s){return new android.car.drivingstate.CarUxRestrictionsManager();} public void disconnect(){}
    }''',
    'android/car/drivingstate/CarUxRestrictionsManager.java': '''package android.car.drivingstate; public class CarUxRestrictionsManager {
      public interface OnUxRestrictionsChangedListener {void onUxRestrictionsChanged(CarUxRestrictions r);}
      public void registerListener(OnUxRestrictionsChangedListener l){} public void unregisterListener(){}
      public CarUxRestrictions getCurrentCarUxRestrictions(){return new CarUxRestrictions(true,511);}
    }''',
    'android/content/Context.java': '''package android.content; public class Context {
      public final android.media.AudioManager fixtureAudio=new android.media.AudioManager();
      public Context getApplicationContext(){return this;} public <T>T getSystemService(Class<T> c){return c.cast(fixtureAudio);}
      public java.io.File getCacheDir(){return new java.io.File(System.getenv("TMPDIR"));}
      public int checkSelfPermission(String p){return -1;} public java.io.File getFilesDir(){return getCacheDir();}
      public android.content.SharedPreferences getSharedPreferences(String n,int mode){
        return (android.content.SharedPreferences)java.lang.reflect.Proxy.newProxyInstance(getClassLoader(),new Class[]{android.content.SharedPreferences.class},(p,m,a)->{
          if(m.getName().equals("edit"))return java.lang.reflect.Proxy.newProxyInstance(getClassLoader(),new Class[]{android.content.SharedPreferences.Editor.class},(e,x,v)->x.getName().equals("commit")?true:x.getReturnType()==void.class?null:e);
          return m.getName().equals("getAll")?java.util.Map.of():a!=null&&a.length==2?a[1]:null;});
      }
      public ClassLoader getClassLoader(){return getClass().getClassLoader();}
      public android.content.pm.PackageManager getPackageManager(){return new android.content.pm.PackageManager();}
    }''',
    'android/app/Activity.java': '''package android.app; public class Activity extends android.content.ContextWrapper {
      public Activity(){super(null);} public int permission=-1,requests,requestCode,permissionReads;
      protected void onCreate(android.os.Bundle b){} protected void onResume(){} protected void onPause(){} protected void onStop(){}
      public android.view.View contentView; public void setContentView(android.view.View v){contentView=v;}
      public android.content.Intent getIntent(){return new android.content.Intent();}
      public boolean finishing,changing; public boolean isFinishing(){return finishing;}
      public boolean isChangingConfigurations(){return changing;} public boolean isDestroyed(){return false;}
      public void onRequestPermissionsResult(int c,String[] p,int[] g){}
      public java.util.List<Runnable> ui=new java.util.ArrayList<>(); public boolean deferUi;
      public void runOnUiThread(Runnable r){if(deferUi)ui.add(r);else r.run();}
      public android.view.View getCurrentFocus(){return null;}
      public int checkSelfPermission(String p){permissionReads++;return permission;}
      public void requestPermissions(String[] p,int code){requests++;requestCode=code;}
      public android.content.pm.ApplicationInfo getApplicationInfo(){return new android.content.pm.ApplicationInfo();}
      public String getPackageName(){return "io.automaticai.holocene";}
      public <T>T getSystemService(Class<T> c){return c.cast(c==android.app.role.RoleManager.class?
        new android.app.role.RoleManager():c==android.app.NotificationManager.class?new android.app.NotificationManager():c==android.app.job.JobScheduler.class?new android.app.job.JobScheduler():new android.media.AudioManager());}
      public boolean dispatchKeyEvent(android.view.KeyEvent e){return false;}
      public boolean dispatchGenericMotionEvent(android.view.MotionEvent e){return false;}
    }''',
    'android/content/pm/ApplicationInfo.java': 'package android.content.pm; public class ApplicationInfo {public int flags=0;}',
    'android/app/role/RoleManager.java': 'package android.app.role; public class RoleManager {public boolean isRoleAvailable(String s){return false;} public boolean isRoleHeld(String s){return false;}}',
    'android/speech/SpeechRecognizer.java': '''package android.speech; public class SpeechRecognizer {
      public boolean cancelled,destroyed,listening;
      public static boolean isRecognitionAvailable(android.content.Context c){return true;}
      public static boolean isOnDeviceRecognitionAvailable(android.content.Context c){return false;}
      public static SpeechRecognizer createSpeechRecognizer(android.content.Context c){return new SpeechRecognizer();}
      public void cancel(){cancelled=true;} public void destroy(){destroyed=true;}
      public void setRecognitionListener(RecognitionListener r){}
      public void startListening(android.content.Intent i){listening=true;} public void stopListening(){}
    }''',
    'android/graphics/Typeface.java': 'package android.graphics; public class Typeface {public static final Typeface MONOSPACE=new Typeface();}',
    'android/widget/EditText.java': '''package android.widget; public class EditText extends TextView {
      public EditText(android.content.Context c){super(c);} public void setTypeface(android.graphics.Typeface t){}
      public void setBackgroundColor(int c){} public void setMinLines(int n){} public void setSingleLine(boolean b){}
    }''',
    'android/view/View.java': '''package android.view; public class View {
      public interface OnClickListener {void onClick(View v);} public static final int VISIBLE=0,GONE=8;
      public interface OnApplyWindowInsetsListener {WindowInsets onApplyWindowInsets(View v,WindowInsets i);}
      public void setOnApplyWindowInsetsListener(OnApplyWindowInsetsListener l){} public void setPadding(int a,int b,int c,int d){}
      public int visibility; public CharSequence description; private OnClickListener click;
      public boolean enabled=true; public void setEnabled(boolean b){enabled=b;} public boolean isEnabled(){return enabled;}
      public void setVisibility(int v){visibility=v;} public int getVisibility(){return visibility;}
      public ViewParent getParent(){return null;} public void setOnClickListener(OnClickListener l){click=l;}
      public boolean performClick(){if(click==null||!enabled||visibility!=VISIBLE)return false;click.onClick(this);return true;}
      public void setBackgroundColor(int c){} public void setContentDescription(CharSequence s){description=s;}
      public boolean post(Runnable r){r.run();return true;}
    }''',
    'android/view/ViewGroup.java': '''package android.view; public class ViewGroup extends View implements ViewParent {
      public final java.util.List<View> children=new java.util.ArrayList<>();
      public void removeAllViews(){children.clear();} public void removeView(View v){children.remove(v);}
      public void addView(View v,int w,int h){children.add(v);} public void addView(View v){children.add(v);} public void addView(View v,LayoutParams p){children.add(v);}
      public View getChildAt(int i){return i<children.size()?children.get(i):null;}
      public static class LayoutParams {public static final int MATCH_PARENT=-1,WRAP_CONTENT=-2;public LayoutParams(int w,int h){}}
    }''',
    'android/widget/FrameLayout.java': 'package android.widget; public class FrameLayout extends android.view.ViewGroup {public FrameLayout(){} public FrameLayout(android.content.Context c){} public static class LayoutParams extends android.view.ViewGroup.LayoutParams {public LayoutParams(int w,int h){super(w,h);}}}',
    'android/widget/ScrollView.java': 'package android.widget; public class ScrollView extends FrameLayout {public ScrollView(android.content.Context c){super(c);}}',
    'android/widget/Button.java': 'package android.widget; public class Button extends TextView {public Button(android.content.Context c){super(c);} public void setAllCaps(boolean b){} public void setMinHeight(int n){}}',
    'android/view/MotionEvent.java': 'package android.view; public class MotionEvent {private float delta;public MotionEvent(float d){delta=d;} public int getAction(){return 8;} public int getSource(){return 0x400000;} public int getDeviceId(){return 0;} public float getAxisValue(int axis){return axis==26?delta:0;}}',
    'android/webkit/WebSettings.java': '''package android.webkit; public class WebSettings {
      public void setJavaScriptEnabled(boolean b){} public void setDomStorageEnabled(boolean b){}
      public void setMediaPlaybackRequiresUserGesture(boolean b){} public void setAllowFileAccess(boolean b){}
      public void setAllowContentAccess(boolean b){} public void setMixedContentMode(int v){}
    }''',
    'android/webkit/WebViewClient.java': '''package android.webkit; public class WebViewClient {
      public void onPageStarted(WebView v,String u,android.graphics.Bitmap b){} public void onPageFinished(WebView v,String u){}
      public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r){return false;}
      public void onReceivedError(WebView v,WebResourceRequest r,WebResourceError e){}
      public void onReceivedHttpError(WebView v,WebResourceRequest r,WebResourceResponse p){}
      public boolean onRenderProcessGone(WebView v,RenderProcessGoneDetail d){return false;}
    }''',
    'android/webkit/WebChromeClient.java': '''package android.webkit; public class WebChromeClient {
      public void onPermissionRequest(PermissionRequest r){} public void onPermissionRequestCanceled(PermissionRequest r){}
    }''',
    'android/webkit/WebView.java': '''package android.webkit; public class WebView extends android.view.ViewGroup {
      public static final java.util.List<String> wire=new java.util.ArrayList<>(); public final java.util.List<String> scripts=new java.util.ArrayList<>();
      public static int starts,finishes; public String url="https://agent-pad.delo.sh/"; public final java.util.Map<String,Object> bridges=new java.util.HashMap<>();
      private WebViewClient client; private WebChromeClient chrome; private WebSettings settings=new WebSettings();
      public WebView(){} public WebView(android.content.Context c){}
      public void onResume(){} public void onPause(){} public void resumeTimers(){} public void stopLoading(){}
      public void setBackgroundColor(int c){} public static void setWebContentsDebuggingEnabled(boolean b){}
      public WebSettings getSettings(){return settings;} public void setWebViewClient(WebViewClient c){client=c;}
      public void setWebChromeClient(WebChromeClient c){chrome=c;} public void addJavascriptInterface(Object o,String n){bridges.put(n,o);}
      public void loadUrl(String s){url=s;wire.add("load\\t"+s);if(client!=null){starts++;client.onPageStarted(this,s,null);finishes++;client.onPageFinished(this,s);}}
      public void destroy(){} public String getUrl(){return url;}
      public void evaluateJavascript(String s,ValueCallback<String> c){scripts.add(s);wire.add("js\\t"+s);}
    }''',
    'android/speech/tts/TextToSpeech.java': '''package android.speech.tts; public class TextToSpeech {
      public interface OnInitListener {void onInit(int status);} public static TextToSpeech latest; public OnInitListener init;
      public UtteranceProgressListener listener; public final java.util.List<String> spoken=new java.util.ArrayList<>(),ids=new java.util.ArrayList<>();
      public boolean stopped,speaking=true;public TextToSpeech(){latest=this;} public TextToSpeech(android.content.Context c,OnInitListener l){latest=this;init=l;}
      public void initialized(){init.onInit(0);} public int setLanguage(java.util.Locale l){return 0;}
      public int setAudioAttributes(android.media.AudioAttributes a){return 0;}
      public int setOnUtteranceProgressListener(UtteranceProgressListener l){listener=l;return 0;}
      public int speak(CharSequence t,int q,android.os.Bundle b,String id){spoken.add(t.toString());ids.add(id);return 0;}
      public boolean isSpeaking(){return speaking;} public int stop(){stopped=true;return 0;} public void shutdown(){}
    }''',
    'org/json/JSONObject.java': r'''package org.json; public class JSONObject {
      private final java.util.Map<String,Object> values=new java.util.LinkedHashMap<>();
      public JSONObject(){} public JSONObject(String raw){
        var matcher=java.util.regex.Pattern.compile("\"((?:\\\\.|[^\"\\\\])*)\"\\s*:\\s*\"((?:\\\\.|[^\"\\\\])*)\"").matcher(raw);
        while(matcher.find())values.put(unquote(matcher.group(1)),unquote(matcher.group(2)));
      }
      private static String unquote(String s){return s.replace("\\\"","\"").replace("\\n","\n").replace("\\t","\t").replace("\\\\","\\");}
      public String optString(String k){return String.valueOf(values.getOrDefault(k,""));}
      public JSONObject put(String k,Object v){values.put(k,v);return this;}
      public JSONObject put(String k,int v){return put(k,(Object)v);} public JSONObject put(String k,long v){return put(k,(Object)v);}
      public static String quote(String s){return "\""+s.replace("\\","\\\\").replace("\"","\\\"").replace("\n","\\n").replace("\r","\\r").replace("\t","\\t")+"\"";}
      public String toString(){var j=new java.util.StringJoiner(",","{","}");values.forEach((k,v)->j.add(quote(k)+":"+(v instanceof String?quote((String)v):String.valueOf(v))));return j.toString();}
    }''',
    })
if args.navigation_only or args.navigation_join:
    stubs.update({
      'android/content/Intent.java': stubs['android/content/Intent.java'].replace('private Object extra;', 'public String getStringExtra(String k){return null;} public boolean hasExtra(String k){return false;} public boolean getBooleanExtra(String k,boolean d){return d;} private Object extra;'),
      'android/widget/LinearLayout.java': 'package android.widget; public class LinearLayout extends android.view.ViewGroup {public LinearLayout(android.content.Context c){} public void setOrientation(int n){} public void setGravity(int n){} public void setPadding(int a,int b,int c,int d){} public void setBackgroundColor(int c){} public static class LayoutParams extends android.view.ViewGroup.LayoutParams {public LayoutParams(int w,int h){super(w,h);} public LayoutParams(int w,int h,float f){super(w,h);}}}',
      'android/widget/Button.java': stubs['android/widget/Button.java'].replace('public void setMinHeight(int n){}', 'public void setMinHeight(int n){} public void setMinimumHeight(int n){}'),
      'android/app/NotificationChannel.java': 'package android.app; public class NotificationChannel {public NotificationChannel(String id,CharSequence n,int i){} public void setDescription(String s){} public void setSound(android.net.Uri u,android.media.AudioAttributes a){} public int getImportance(){return 4;}}',
      'android/app/NotificationManager.java': 'package android.app; public class NotificationManager {public void createNotificationChannel(NotificationChannel c){} public boolean areNotificationsEnabled(){return true;} public NotificationChannel getNotificationChannel(String s){return new NotificationChannel(s,s,4);} public void cancel(String s,int i){}}',
      'android/app/job/JobScheduler.java': 'package android.app.job; public class JobScheduler {}',
    })
    # Real JSON decoding is needed for private admission and generation metadata. Never fake policy acceptance.
    del stubs['org/json/JSONObject.java']
for name, content in stubs.items():
    p=work/name; p.parent.mkdir(parents=True, exist_ok=True); p.write_text(content)
sdk=pathlib.Path(os.environ.get('ANDROID_HOME',str(pathlib.Path.home()/'Android/Sdk')))/'platforms/android-35/android.jar'
kotlin=next((pathlib.Path.home()/'.gradle/caches/modules-2/files-2.1/org.jetbrains.kotlin/kotlin-stdlib/2.1.20').glob('*/*.jar'))
classes=args.classes_dir.resolve() if args.classes_dir else root/'apps/auto/app/build/tmp/kotlin-classes/debug'
dependencies=[]
if args.navigation_only or args.navigation_join:
    cache=pathlib.Path.home()/'.gradle/caches/modules-2/files-2.1'
    for module,version in [('org.json/json','20180813'),('com.squareup.okhttp3/okhttp','4.12.0'),('com.squareup.okio/okio-jvm','3.6.0')]:
        dependencies.append(next((cache/module/version).glob('*/*.jar')))
    dependencies.append(root/'apps/auto/app/build/tmp/kotlin-classes/debugUnitTest')
cp=os.pathsep.join(map(str,[classes,*dependencies,sdk,kotlin]))
env={k:os.environ[k] for k in ('PATH','HOME','USER','LANG','TMPDIR','JAVA_HOME') if k in os.environ}
probes = ['ReviewBoundaryProbe', 'PermissionResultProbe']
if args.navigation_only or args.navigation_join:
    probes += ['Holoc145NavigationProbe', 'Holoc145JoinedProbe']
subprocess.run(['javac','-J-Djava.io.tmpdir='+str(work),'--release','17','-cp',cp,'-d',str(work),*[str(p) for p in work.rglob('*.java')],*[str(root/f'apps/auto/tools/review-boundaries/{name}.java') for name in probes]],check=True,env=env)
if args.navigation_join:
    joined_env = dict(env, HOLOC145_NATIVE_CP=str(work)+os.pathsep+cp, HOLOC145_NATIVE_WORK=str(work))
    for key in ('PAD_TEST_DIST', 'PLAYWRIGHT_MODULE', 'CHROMIUM_PATH'):
        if key not in os.environ: raise SystemExit(f'{key} is required for --navigation-join')
        joined_env[key] = os.environ[key]
    if 'PAD_TEST_LEGACY_DIST' in os.environ: joined_env['PAD_TEST_LEGACY_DIST'] = os.environ['PAD_TEST_LEGACY_DIST']
    if 'HOLOC145_OLD_HOST' in os.environ: joined_env['HOLOC145_OLD_HOST'] = os.environ['HOLOC145_OLD_HOST']
    if 'HOLOC159_LIFECYCLE' in os.environ: joined_env['HOLOC159_LIFECYCLE'] = os.environ['HOLOC159_LIFECYCLE']
    if 'HOLOC158_UI_ONLY' in os.environ: joined_env['HOLOC158_UI_ONLY'] = os.environ['HOLOC158_UI_ONLY']
    subprocess.run(['node',str(root/'apps/agent-pad/tests/holoc145-joined.browser.mjs')],check=True,env=joined_env)
    raise SystemExit(0)
if args.navigation_only:
    subprocess.run(['java','-Djava.io.tmpdir='+str(work),'-cp',str(work)+os.pathsep+cp,'Holoc145NavigationProbe'],check=True,env=env)
    raise SystemExit(0)
if not args.cold_only:
    subprocess.run(['java','-Djava.io.tmpdir='+str(work),'-cp',str(work)+os.pathsep+cp,'ReviewBoundaryProbe',*(['--grant-cues-only'] if args.grant_cues_only else [])],check=True,env=env)
if not args.grant_cues_only:
    subprocess.run(['java','-Djava.io.tmpdir='+str(work),'-cp',str(work)+os.pathsep+cp,'PermissionResultProbe',*(['--cold-only'] if args.cold_only else [])],check=True,env=env)
