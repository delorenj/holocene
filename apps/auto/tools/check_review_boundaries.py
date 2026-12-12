#!/usr/bin/env python3
"""Compile/run actual candidate bytecode probes with narrow framework effects stubbed. No device calls."""
import os, pathlib, subprocess, tempfile
root = pathlib.Path(__file__).resolve().parents[3]
scratch = pathlib.Path(os.environ['TMPDIR']).resolve()
if 'holocene-pm/cache/scratch' not in str(scratch):
    raise SystemExit('TMPDIR must be profile scratch, never /tmp')
work = pathlib.Path(tempfile.mkdtemp(prefix='native-boundaries-', dir=scratch))
stubs = {
'android/os/SystemClock.java': 'package android.os; public final class SystemClock { public static long now=1000; public static long elapsedRealtime(){return now;} public static long uptimeMillis(){return now;} }',
'android/os/Looper.java': 'package android.os; public class Looper { public static Looper getMainLooper(){return new Looper();} }',
'android/os/Handler.java': 'package android.os; public class Handler { public Handler(){} public Handler(Looper l){} public boolean queued=false; public final java.util.List<Runnable> posted=new java.util.ArrayList<>(),delayed=new java.util.ArrayList<>(); public boolean post(Runnable r){if(queued)posted.add(r);else r.run();return true;} public void drain(){int n=0;while(!posted.isEmpty()){if(++n>100)throw new AssertionError("post loop");posted.remove(0).run();}} public boolean postDelayed(Runnable r,long ms){delayed.add(r);return true;} public void removeCallbacks(Runnable r){posted.remove(r);delayed.remove(r);} public void removeCallbacksAndMessages(Object t){posted.clear();delayed.clear();} }',
'android/util/Log.java': 'package android.util; public class Log {public static final java.util.List<String> lines=new java.util.ArrayList<>(); public static int i(String t,String m){lines.add(m);return 0;} public static int w(String t,String m){return 0;} }',
'android/app/Activity.java': 'package android.app; public class Activity extends android.content.ContextWrapper { public Activity(){super(null);} public int permission=-1,requests=0,requestCode; protected void onResume(){} protected void onPause(){} protected void onStop(){} public boolean finishing,changing; public boolean isFinishing(){return finishing;} public boolean isChangingConfigurations(){return changing;} public void onRequestPermissionsResult(int c,String[] p,int[] g){} public android.content.pm.PackageManager getPackageManager(){return new android.content.pm.PackageManager();} public java.util.List<Runnable> ui=new java.util.ArrayList<>(); public boolean deferUi; public void runOnUiThread(Runnable r){if(deferUi)ui.add(r);else r.run();} public android.content.Context getApplicationContext(){return this;} public java.io.File getCacheDir(){return new java.io.File(System.getenv("TMPDIR"));} public int checkSelfPermission(String p){return permission;} public void requestPermissions(String[] p,int code){requests++;requestCode=code;} }',
'android/media/MediaRecorder.java': """package android.media; public class MediaRecorder {
 public interface OnInfoListener { void onInfo(MediaRecorder r,int what,int extra); }
 public OnInfoListener listener; public static MediaRecorder latest; public boolean stopped,released; public String path;
 public MediaRecorder(){latest=this;} public MediaRecorder(android.content.Context c){latest=this;}
 public void setOnInfoListener(OnInfoListener l){listener=l;} public void limit(){listener.onInfo(this,800,0);}
 public void setAudioSource(int x){} public void setOutputFormat(int x){} public void setAudioEncoder(int x){} public void setAudioChannels(int x){} public void setAudioSamplingRate(int x){} public void setAudioEncodingBitRate(int x){} public void setMaxDuration(int x){} public void setOutputFile(String x){path=x;} public void prepare(){} public void start(){} public int getMaxAmplitude(){return 8192;}
 public void stop(){stopped=true;if(path!=null)try{java.nio.file.Files.writeString(java.nio.file.Path.of(path),"fixture-ogg");}catch(Exception e){throw new RuntimeException(e);}} public void release(){released=true;}
 }""",
'android/content/pm/PackageManager.java': 'package android.content.pm; public class PackageManager {public boolean hasSystemFeature(String feature){return true;}}',
'android/widget/TextView.java': 'package android.widget; public class TextView extends android.view.View {public CharSequence text; public void setText(CharSequence t){text=t;} public CharSequence getText(){return text;}}',
'android/net/Uri.java': 'package android.net; public class Uri {public String toString(){return "https://agent-pad.delo.sh/";}}',
'android/webkit/PermissionRequest.java': 'package android.webkit; public class PermissionRequest {public android.net.Uri getOrigin(){return new android.net.Uri();} public String[] getResources(){return new String[]{"android.webkit.resource.AUDIO_CAPTURE"};} public boolean denied,granted; public void deny(){denied=true;} public void grant(String[] r){granted=true;}}',
'android/view/View.java': 'package android.view; public class View {}',
'android/view/ViewGroup.java': 'package android.view; public class ViewGroup extends View {}',
'android/webkit/WebView.java': 'package android.webkit; public class WebView extends android.view.ViewGroup {public java.util.List<String> scripts=new java.util.ArrayList<>(); public void onResume(){} public void onPause(){} public void resumeTimers(){} public String getUrl(){return "https://agent-pad.delo.sh/";} public void evaluateJavascript(String s,ValueCallback<String> c){scripts.add(s);} }',
'android/util/Base64.java': 'package android.util; public class Base64 {public static String encodeToString(byte[] b,int f){return java.util.Base64.getEncoder().encodeToString(b);} }',
'android/media/AudioAttributes.java': 'package android.media; public class AudioAttributes { public static class Builder {public Builder setUsage(int x){return this;} public Builder setContentType(int x){return this;} public AudioAttributes build(){return new AudioAttributes();}} }',
'android/speech/SpeechRecognizer.java': 'package android.speech; public class SpeechRecognizer { public boolean cancelled,destroyed,listening; public static boolean isRecognitionAvailable(android.content.Context c){return true;} public static SpeechRecognizer createSpeechRecognizer(android.content.Context c){return new SpeechRecognizer();} public void cancel(){cancelled=true;} public void destroy(){destroyed=true;} public void setRecognitionListener(RecognitionListener r){} public void startListening(android.content.Intent i){listening=true;} public void stopListening(){} }',
'android/media/AudioManager.java': 'package android.media; public class AudioManager {public interface OnAudioFocusChangeListener {void onAudioFocusChange(int c);} public boolean isMusicActive(){return false;} public int requestAudioFocus(AudioFocusRequest r){return 1;} public int abandonAudioFocusRequest(AudioFocusRequest r){return 1;} }',
'android/media/AudioFocusRequest.java': 'package android.media; public class AudioFocusRequest { public static class Builder { public Builder(int g){} public Builder setAudioAttributes(AudioAttributes a){return this;} public Builder setOnAudioFocusChangeListener(AudioManager.OnAudioFocusChangeListener l,android.os.Handler h){return this;} public AudioFocusRequest build(){return new AudioFocusRequest();} } }',
'android/speech/tts/TextToSpeech.java': 'package android.speech.tts; public class TextToSpeech {public final java.util.List<String> spoken=new java.util.ArrayList<>(); public boolean stopped,speaking=true; public int speak(CharSequence t,int q,android.os.Bundle b,String id){spoken.add(t.toString());return 0;} public boolean isSpeaking(){return speaking;} public int stop(){stopped=true;return 0;} }',
'org/json/JSONObject.java': 'package org.json; public class JSONObject {public static String quote(String s){return "\\\""+s+"\\\"";} public JSONObject put(String k,Object v){return this;} public JSONObject put(String k,int v){return this;} public JSONObject put(String k,long v){return this;} }',
}
for name, content in stubs.items():
    p=work/name; p.parent.mkdir(parents=True, exist_ok=True); p.write_text(content)
sdk=pathlib.Path(os.environ.get('ANDROID_HOME',str(pathlib.Path.home()/'Android/Sdk')))/'platforms/android-35/android.jar'
kotlin=next((pathlib.Path.home()/'.gradle/caches/modules-2/files-2.1/org.jetbrains.kotlin/kotlin-stdlib/2.1.20').glob('*/*.jar'))
classes=root/'apps/auto/app/build/tmp/kotlin-classes/debug'
cp=os.pathsep.join(map(str,[classes,sdk,kotlin]))
env={k:os.environ[k] for k in ('PATH','HOME','USER','LANG','TMPDIR','JAVA_HOME') if k in os.environ}
subprocess.run(['javac','-J-Djava.io.tmpdir='+str(work),'--release','17','-cp',cp,'-d',str(work),*[str(p) for p in work.rglob('*.java')],str(root/'apps/auto/tools/review-boundaries/ReviewBoundaryProbe.java')],check=True,env=env)
subprocess.run(['java','-Djava.io.tmpdir='+str(work),'-cp',str(work)+os.pathsep+cp,'ReviewBoundaryProbe'],check=True,env=env)
