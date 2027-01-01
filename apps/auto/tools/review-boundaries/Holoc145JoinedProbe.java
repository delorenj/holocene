import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import kotlin.Unit;
import kotlin.jvm.functions.Function1;
import sh.delo.holocene.auto.*;

/**
 * Actual Activity -> showView -> AgentPadHost WebView scripts, carried to the actual built renderer by JSONL's
 * base64/tab wire. Only framework/audio/network effects are fake. This is NOT installed/Honda/audio proof.
 */
public class Holoc145JoinedProbe {
  static void put(Object o,String n,Object v)throws Exception { ReviewBoundaryProbe.put(o,n,v); }
  static Object get(Object o,String n)throws Exception { return ReviewBoundaryProbe.get(o,n); }
  static Object call(Object o,String n,Class<?>[] types,Object... args)throws Exception { return ReviewBoundaryProbe.invoke(o,n,types,args); }
  static void check(boolean ok,String message){if(!ok)throw new AssertionError(message);}
  static final Class<?>[] NONE=new Class<?>[0];
  static final HostUx ALLOWED=new HostUx(true, HostUx.NO_SETUP|HostUx.NO_KEYBOARD|HostUx.NO_TEXT_MESSAGE|HostUx.NO_VIDEO,0,0,0);
  static final class Fixture {
    final boolean oldHost;
    final SpeechHost voice=new SpeechHost(new android.content.Context(),null);
    final AgentPadHost pad;
    final MainActivity activity;
    final DriveControls controls;
    final android.widget.Button button;
    final android.widget.LinearLayout menuViews;
    final android.media.session.MediaSession.Callback wheel;
    final Object host;
    int spoken;
    Fixture()throws Exception { this(false); }
    Fixture(boolean oldHost)throws Exception {
      this.oldHost=oldHost;
      android.os.SystemClock.now=20000;
      pad=ReviewBoundaryProbe.readyPad(voice);
      activity=ReviewBoundaryProbe.activity(voice,pad);
      activity.permission=0;
      put(pad,"activity",activity);put(pad,"surface","");
      var container=new android.widget.FrameLayout(activity);
      put(pad,"container",container);put(activity,"content",container);
      put(activity,"body",new android.widget.LinearLayout(activity));
      put(activity,"tabs",new android.widget.LinearLayout(activity));
      put(activity,"scroll",new android.widget.ScrollView(activity));
      put(activity,"status",new android.widget.TextView(activity));
      put(activity,"learnSwallowed",new HashSet<Integer>());
      put(activity,"timers",new android.os.Handler());
      put(activity,"resumed",true);put(activity,"showingPad",true);
      put(activity,"tab",PadTab.PAD);put(activity,"hostUx",ALLOWED);
      controls=(DriveControls)get(activity,"controls");controls.setActive(true);
      KeyInspector inspector=(KeyInspector)ReviewBoundaryProbe.alloc(KeyInspector.class);
      put(inspector,"buffer",new KeyLogBuffer(200));put(inspector,"main",new android.os.Handler());
      put(inspector,"dedupe",new KeyRouteDedupe(120L));
      inspector.setMeta(() -> java.util.Collections.emptyMap());
      put(inspector,"autoUpload",(Runnable)()->{});
      ExecutorService discard=(ExecutorService)java.lang.reflect.Proxy.newProxyInstance(getClass().getClassLoader(),
        new Class[]{ExecutorService.class},(p,m,a)->null);
      put(inspector,"io",discard);put(activity,"inspector",inspector);
      voice.setOnArbiterDecision(d->{try{call(activity,"onMicrophoneSpeechDecision",new Class[]{SpeechDecision.class},d);}
        catch(Exception e){throw new RuntimeException(e);}return Unit.INSTANCE;});
      pad.setOnPadEvent(e->{try{call(activity,"onPadEvent",new Class[]{PadEvent.class},e);}
        catch(Exception x){throw new RuntimeException(x);}return Unit.INSTANCE;});
      call(activity,"bindPadMenuReport",NONE);
      if(oldHost) {button=null;menuViews=null;} else {
        // Construct the SAME layout subtree attached by production onCreate, not a fabricated button.
        menuViews=(android.widget.LinearLayout)call(activity,"makeAppMenuControls",NONE);
        button=(android.widget.Button)menuViews.getChildAt(0);
      }
      host=call(activity,"createCarHost",NONE);
      var session=new WheelSession(activity,(code,action,repeat,event)->{
        try{return (boolean)call(activity,"sessionKey",new Class[]{int.class,int.class,int.class,android.view.KeyEvent.class},code,action,repeat,event);}
        catch(Exception e){throw new RuntimeException(e);}},
        (name,code)->{try{call(activity,"sessionCallback",new Class[]{String.class,Integer.class},name,code);}
          catch(Exception e){throw new RuntimeException(e);}return Unit.INSTANCE;});
      session.acquire();wheel=android.media.session.MediaSession.latest.callback;
      // This is the real host constructor/output and strict completion path, not a stored heard callback invocation.
      voice.getFeedback().prepare();android.speech.tts.TextToSpeech.latest.initialized();
      call(activity,"applyMode",NONE);
    }
    void tick(){android.os.SystemClock.now+=1000;voice.getArbiter().tick();}
    void complete()throws Exception {
      for(int count=0;count<100;count++){
        tick();
        var tts=android.speech.tts.TextToSpeech.latest;
        if(spoken<tts.ids.size()){
          String id=tts.ids.get(spoken++);
          tts.listener.onStart(id);tts.listener.onDone(id);
        }else if(voice.getArbiter().getCurrent()==null&&voice.getArbiter().getQueued().isEmpty())return;
        else throw new AssertionError("speech did not reach the fake TTS boundary");
      }
      throw new AssertionError("speech loop");
    }
    void tap(){tick();check(button.performClick(),"production App menu unavailable");}
    void ui(String field)throws Exception {
      tick();((android.widget.Button)get(activity,field)).performClick();
    }
    void next(){tick();wheel.onSkipToNext();}
    void previous(){tick();wheel.onSkipToPrevious();}
    void stop(){tick();wheel.onStop();}
    void play(){tick();wheel.onPlay();}
    void key(int code){tick();activity.dispatchKeyEvent(new android.view.KeyEvent(0,code,0));
      activity.dispatchKeyEvent(new android.view.KeyEvent(1,code,0));}
    void holdMenu(){
      tick();activity.dispatchKeyEvent(new android.view.KeyEvent(0,Keys.NAVIGATE_PREVIOUS,0));
      android.os.SystemClock.now+=600;
      activity.dispatchKeyEvent(new android.view.KeyEvent(0,Keys.NAVIGATE_PREVIOUS,1));
      activity.dispatchKeyEvent(new android.view.KeyEvent(1,Keys.NAVIGATE_PREVIOUS,0));
    }
    void rotary(float delta){tick();activity.dispatchGenericMotionEvent(new android.view.MotionEvent(delta));}
    Object bridge()throws Exception {return ReviewBoundaryProbe.bridge(pad);}
    void bridge(String name,String... args)throws Exception {
      Class<?>[] types=new Class<?>[args.length];Arrays.fill(types,String.class);call(bridge(),name,types,(Object[])args);
    }
    @SuppressWarnings("unchecked")
    void mode(HostUx ux)throws Exception {
      ((Function1<HostUx,Unit>)get(host,"onUx")).invoke(ux);
      ((Function1<Boolean,Unit>)get(host,"onUnrestrictedChange")).invoke(ux.getUnrestricted());
    }
    String state()throws Exception {
      var menu=(SpokenActions)get(activity,"spokenActions");
      return ((PadTab)get(activity,"tab")).name()+"\t"+(menu.getSelected()==null?"":menu.getSelected().getId())+
        "\t"+get(activity,"pageMenu")+"\t"+controls.locked(android.os.SystemClock.now)+"\t"+activity.requests;
    }
  }
  static void nativeRegressions()throws Exception {
    Fixture f=new Fixture();
    check(f.button.text.equals("App menu")&&f.button.description.equals("App menu"),"ambiguous entry label");
    check(f.menuViews.children.size()==5,"production menu subtree omitted controls");
    for(String field:List.of("menuNext","menuChoose","menuCancel")){
      var view=(android.widget.Button)get(f.activity,field);
      check(view.text.equals(field.substring(4))&&view.description.equals(view.text),"inaccessible control "+field);
    }
    call(f.activity,"offerDrivingNavigation",NONE);f.complete();
    android.webkit.WebView.wire.clear();f.next();f.previous();f.rotary(-1);
    String initial=String.join("\n",android.webkit.WebView.wire);
    check(initial.contains("select_next")&&initial.contains("select_prev"),"unsolicited guidance stole normal selections");
    check(!((SpokenActions)get(f.activity,"spokenActions")).getOpen(),"selection opted into navigation");
    f.tap();f.previous();
    check(get(f.activity,"tab")==PadTab.PAD,"unheard native menu confirmed");
    f.complete();f.next();f.play();
    check(get(f.activity,"tab")==PadTab.PAD,"original mapped Confirm bypassed native heard gate");
    f.complete();f.rotary(-1);
    check(((SpokenActions)get(f.activity,"spokenActions")).getSelected().getId().equals("tab:PAD"),"rotary Previous became Confirm");
    f.complete();f.next();f.complete();f.previous();
    check(get(f.activity,"tab")==PadTab.WINGMAN,"actual callback did not execute showView Wingman");
    check(android.webkit.WebView.wire.stream().anyMatch(s->s.startsWith("load\t")&&s.contains("surface=wingman")),"no actual Wingman load URL");
    check(!f.controls.locked(android.os.SystemClock.now)&&!f.pad.recordingLive()&&f.activity.requests==0,"navigation captured or requested permission");
    f.tap();f.complete();f.stop();f.previous();
    check(!((SpokenActions)get(f.activity,"spokenActions")).getOpen(),"Stop did not cancel, or ordinary Previous reopened navigation");
    f.tap();check(((SpokenActions)get(f.activity,"spokenActions")).getOpen(),"Navigation not recoverable after Cancel");
    f.stop();f.mode(HostUx.Companion.getPARKED());f.mode(HostUx.Companion.getUNKNOWN());
    check(f.button.visibility==8,"unknown host should not imply permitted controls");
    check(((android.widget.TextView)get(f.activity,"menuSelection")).text.toString().contains("unavailable"),"no truthful unavailable state");
    // No touch permitted does not remove the nonvisual menu or any of its destinations.
    for(PadTab destination:PadTabs.INSTANCE.getALL()){
      f.holdMenu();f.complete();
      for(int i=0;i<PadTabs.INSTANCE.getALL().indexOf(destination);i++){f.next();f.complete();}
      f.play();check(get(f.activity,"tab")==destination,"host-limited nonvisual destination unreachable "+destination);
      f.complete();f.stop();
    }
    f.mode(ALLOWED);
    String serialized=f.controls.getMapping().serialize();
    var custom=KeyMapping.Companion.parse("DPAD_LEFT=SELECT_PREV;DPAD_RIGHT=SELECT_NEXT;ENTER=TOGGLE_RECORD;ESCAPE=CANCEL;MEDIA_PREVIOUS=SELECT_PREV").getMapping();
    f.controls.setMapping(custom);f.tap();f.complete();f.key(Keys.DPAD_LEFT);
    check(((SpokenActions)get(f.activity,"spokenActions")).getSelected().getId().equals("reload"),"non-nominated custom Previous became Confirm");
    f.key(Keys.ESCAPE);
    check(!((SpokenActions)get(f.activity,"spokenActions")).getOpen(),"custom Cancel did not leave");
    f.controls.setMapping(KeyMapping.Companion.getDEFAULT());
    check(f.controls.getMapping().serialize().equals(serialized),"navigation rewrote saved mapping");
    for(int code:Keys.INSTANCE.getPROTECTED())check(!f.activity.dispatchKeyEvent(new android.view.KeyEvent(0,code,0)),"protected key consumed");
    f.controls.onPadEvent("recording");f.tap();check(!((SpokenActions)get(f.activity,"spokenActions")).getOpen(),"Navigation defeated recording lock");
    f.controls.onPadEvent("stopped");
    call(f.activity,"onPause",NONE);call(f.activity,"onResume",NONE);f.tap();
    check(((SpokenActions)get(f.activity,"spokenActions")).getOpen(),"pause/resume stranded explicit navigation");
    f.stop();
    for(PadTab destination:PadTabs.INSTANCE.getALL()){
      f.tap();f.complete();
      for(int i=0;i<PadTabs.INSTANCE.getALL().indexOf(destination);i++){f.next();f.complete();}
      f.previous();check(get(f.activity,"tab")==destination,"unreachable destination "+destination);f.complete();f.stop();
    }
    check(!f.pad.recordingLive()&&f.activity.requests==0,"native regression produced a private effect");
    System.out.println("PASS Activity/button -> actual showView all destinations; strict fake-TTS gate, normal/custom/rotary/Cancel/protected/recording regression boundaries (not Honda)");
    uiRegressions();
  }
  static void uiRegressions()throws Exception {
    Fixture f=new Fixture();
    // No MediaSession callbacks or hardware keys at all: operate the real native controls.
    f.tap();
    check(((android.widget.TextView)get(f.activity,"menuSelection")).text.equals("Agent Pad"),"selected option not displayed");
    f.ui("menuChoose");check(get(f.activity,"tab")==PadTab.PAD,"early UI Choose bypassed speech");
    f.complete();f.ui("menuNext");
    check(((android.widget.TextView)get(f.activity,"menuSelection")).text.equals("Wingman"),"UI Next did not update selection");
    var interrupted=f.voice.getArbiter().getCurrent();
    if(interrupted!=null)f.voice.getArbiter().focusLost(interrupted.getId(),"fixture_interruption",false);
    f.complete();f.ui("menuChoose");
    check(get(f.activity,"tab")==PadTab.PAD,"interrupted choice admitted");
    f.ui("menuCancel");f.tap();f.complete();
    f.ui("menuNext");f.complete();f.ui("menuChoose");
    check(get(f.activity,"tab")==PadTab.WINGMAN,"no-input UI cannot reach Wingman");
    // A queued/double Choose after menu closure MUST NOT turn into Record/Send.
    android.webkit.WebView.wire.clear();call(f.activity,"menuInput",new Class[]{DriveAction.class},DriveAction.TOGGLE_RECORD);
    check(android.webkit.WebView.wire.isEmpty()&&!f.pad.recordingLive(),"stale UI Choose escaped menu admission");
    for(PadTab destination:PadTabs.INSTANCE.getALL()){
      f.tap();f.complete();
      for(int i=0;i<PadTabs.INSTANCE.getALL().indexOf(destination);i++){f.ui("menuNext");f.complete();}
      f.ui("menuChoose");check(get(f.activity,"tab")==destination,"UI-only unreachable "+destination);
      f.complete();f.ui("menuCancel");
    }
    f.tap();f.complete();
    for(HostUx ux:List.of(HostUx.Companion.getUNKNOWN(),
      new HostUx(true,HostUx.LIMIT_CONTENT,0,4,1),new HostUx(true,HostUx.LIMIT_STRING_LENGTH,4,0,0))){
      f.mode(ux);f.ui("menuChoose");f.ui("menuNext");
      check(f.button.visibility==8,"host limits ignored");
      check(((android.widget.Button)get(f.activity,"menuNext")).visibility==8,"restricted host exposes controls");
    }
    f.mode(ALLOWED);f.ui("menuChoose"); // host change invalidates prior readback
    check(get(f.activity,"navigationMenuReady").equals(false),"host change kept heard authorization");
    f.ui("menuCancel");f.tap();f.complete();f.ui("menuCancel");
    f.mode(new HostUx(true,HostUx.LIMIT_CONTENT,0,5,1));
    f.tap();f.complete();f.ui("menuNext");f.complete();f.ui("menuNext");f.complete();f.ui("menuChoose");
    check(get(f.activity,"tab")==PadTab.DIAGNOSTICS,"bounded root destination unavailable");
    check(((android.widget.Button)get(f.activity,"menuNext")).visibility==8,"nested native menu exceeded maxDepth");
    check(f.button.visibility==0,"root recovery lost under nested depth limit");
    f.tap();check(((android.widget.Button)get(f.activity,"menuNext")).visibility==0,"root menu did not recover");
    f.ui("menuCancel");f.mode(ALLOWED);
    f.tap();f.complete();f.ui("menuChoose"); // Diagnostics mode refresh opens its menu; return to Pad first.
    check(!((SpokenActions)get(f.activity,"spokenActions")).getOpen(),"Pad did not leave diagnostics menu");
    put(f.activity,"diagnosticArming",true);f.tap();
    check(!((SpokenActions)get(f.activity,"spokenActions")).getOpen(),"arming lock defeated");
    put(f.activity,"diagnosticArming",false);
    var custom=KeyMapping.Companion.parse("DPAD_LEFT=SELECT_PREV;DPAD_RIGHT=SELECT_NEXT;ENTER=TOGGLE_RECORD;ESCAPE=CANCEL").getMapping();
    String saved=custom.serialize();f.controls.setMapping(custom);
    f.tap();f.complete();f.ui("menuNext");f.complete();f.ui("menuChoose");
    check(get(f.activity,"tab")==PadTab.WINGMAN,"UI controls depend on default media mappings");
    check(saved.equals(f.controls.getMapping().serialize()),"UI menu rewrote custom mapping");
    // Delayed completion from a cancelled menu cannot authorize its reopened successor.
    f.tap();f.tick();
    var tts=android.speech.tts.TextToSpeech.latest;String stale=tts.ids.get(tts.ids.size()-1);
    f.ui("menuCancel");f.tap();tts.listener.onStart(stale);tts.listener.onDone(stale);
    f.ui("menuChoose");check(get(f.activity,"navigationMenuReady").equals(false),"stale completion authorized reopened menu");
    f.complete();f.ui("menuCancel");
    String allSpeech=String.join("",android.speech.tts.TextToSpeech.latest.spoken);
    check(!allSpeech.contains("MEDIA_")&&!allSpeech.contains("DPAD_")&&!allSpeech.contains("two-button"),"raw input lecture");
    check(allSpeech.split("Next changes the option",-1).length==2,"help repeated on reopen/submenu");
    check(f.activity.requests==0&&!f.pad.recordingLive(),"UI exploration caused a private effect");
    System.out.println("PASS production App menu subtree: no-key Next/Choose/Cancel, visible selection, concise speech, interrupted readback, stale clicks, host limits and arming (fake effects only)");
  }
  static String b64(String s){return Base64.getEncoder().encodeToString(s.getBytes(StandardCharsets.UTF_8));}
  static String unb64(String s){return new String(Base64.getDecoder().decode(s),StandardCharsets.UTF_8);}
  public static void main(String[] args)throws Exception {
    Fixture f=new Fixture(args.length>0 && args[0].equals("old"));
    android.webkit.WebView.wire.clear();
    System.out.println("READY");System.out.flush();
    try(var input=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))){
      for(String line;(line=input.readLine())!=null;){
        String[] encoded=line.split("\t",-1);String[] a=new String[encoded.length];
        a[0]=encoded[0];for(int i=1;i<a.length;i++)a[i]=unb64(encoded[i]);
        switch(a[0]){
          case "legacyPage" -> { if(f.oldHost) put(f.activity,"tab",PadTab.WINGMAN); ((android.webkit.WebView)get(f.pad,"web")).loadUrl("https://agent-pad.delo.sh/?surface=wingman"); }
          case "oldOpen" -> call(f.activity,"executeAction",new Class[]{String.class},"page");
          case "oldConfirm" -> call(f.activity,"perform",new Class[]{DriveResult.class},new DriveResult(true,DriveAction.TOGGLE_RECORD,null));
          case "strictPage" -> ((android.webkit.WebView)get(f.pad,"web")).loadUrl("https://agent-pad.delo.sh/?nav=1&surface=wingman");
          case "tap" -> f.tap(); case "next" -> f.next(); case "previous" -> f.previous();
          case "uiNext" -> f.ui("menuNext"); case "uiChoose" -> f.ui("menuChoose"); case "uiCancel" -> f.ui("menuCancel");
          case "play" -> f.play(); case "stop" -> f.stop(); case "complete" -> f.complete();
          case "key" -> f.key(Integer.parseInt(a[1]));case "rotary" -> f.rotary(Float.parseFloat(a[1]));
          case "cue" -> f.bridge("navigationCue",a[1],a[2],a[3]);
          case "cancelCue" -> f.bridge("cancelNavigation",a[1],a[2]);
          case "speech" -> f.bridge("speakUi",a[1]);case "event" -> f.bridge("padEvent",a[1]);
          case "snapshot" -> {
            System.out.println("OUT\t"+b64("snapshot\t"+get(f.pad,"digestPageNonce")+"\t"+get(f.pad,"hostJson")));
          }
          case "mode" -> f.mode(a[1].equals("parked")?HostUx.Companion.getPARKED():a[1].equals("unknown")?HostUx.Companion.getUNKNOWN():ALLOWED);
          case "pause" -> call(f.activity,"onPause",NONE);case "resume" -> call(f.activity,"onResume",NONE);
          case "interrupt" -> {
            var current=f.voice.getArbiter().getCurrent();
            if(current!=null)f.voice.getArbiter().focusLost(current.getId(),"fixture_interruption",false);
          }
          default -> throw new AssertionError("unknown command "+a[0]);
        }
        for(String wire:android.webkit.WebView.wire)System.out.println("OUT\t"+b64(wire));
        android.webkit.WebView.wire.clear();
        System.out.println("DONE\t"+b64(f.state()));System.out.flush();
      }
    }
  }
}
