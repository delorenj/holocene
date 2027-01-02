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
    final boolean oldHost,initialized;
    final SpeechHost voice;
    final AgentPadHost pad;
    final MainActivity activity;
    final DriveControls controls;
    final android.widget.Button button;
    final android.widget.LinearLayout menuViews;
    final android.media.session.MediaSession.Callback wheel;
    final Object host;
    int spoken;
    Fixture()throws Exception { this(false); }
    Fixture(boolean oldHost)throws Exception { this(oldHost,false); }
    Fixture(boolean oldHost,boolean coldSpeech)throws Exception {this(oldHost,coldSpeech,false);}
    Fixture(boolean oldHost,boolean coldSpeech,boolean initialize)throws Exception {
      this.oldHost=oldHost;this.initialized=initialize;
      if(initialize){
        android.os.SystemClock.now=20000;
        // Only external custody/installer IO is substituted. MainActivity, SpeechHost, AgentPadHost,
        // settings, native controls and both WebView clients are constructed by production onCreate.
        Object access=ReviewBoundaryProbe.fixtureNativeAccess();
        put(access,"credentials",get(get(access,"coordinator"),"resolver"));
        var singleton=access.getClass().getDeclaredField("instance");singleton.setAccessible(true);singleton.set(null,access);
        activity=new MainActivity();activity.permission=0;
        put(activity,"enrollmentWorker",discardWorker());
        int starts=android.webkit.WebView.starts,finishes=android.webkit.WebView.finishes;
        call(activity,"onCreate",new Class[]{android.os.Bundle.class},(Object)null);
        voice=(SpeechHost)get(activity,"voice");pad=(AgentPadHost)get(activity,"pad");
        controls=(DriveControls)get(activity,"controls");host=get(activity,"carHost");
        check(host!=null,"onCreate did not construct real CarHost");
        check(android.webkit.WebView.starts>starts&&android.webkit.WebView.finishes>finishes,
          "cold onCreate missed production WebView client callbacks");
        check(((android.webkit.WebView)get(pad,"web")).bridges.containsKey("HoloceneNative"),"cold bridge missing");
        put(get(activity,"inspector"),"io",discardWorker()); // no key-log uploads/files in the fake-effects run
        var root=(android.widget.LinearLayout)activity.contentView;
        menuViews=(android.widget.LinearLayout)root.getChildAt(1);button=(android.widget.Button)menuViews.getChildAt(0);
        voice.getFeedback().prepare();
        if(!coldSpeech)android.speech.tts.TextToSpeech.latest.initialized();
        call(activity,"onResume",NONE);
        wheel=android.media.session.MediaSession.latest.callback;
        return;
      }
      voice=new SpeechHost(new android.content.Context(),null);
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
      voice.getFeedback().prepare();
      if(!coldSpeech)android.speech.tts.TextToSpeech.latest.initialized();
      call(activity,"applyMode",NONE);
    }
    static ExecutorService discardWorker(){return (ExecutorService)java.lang.reflect.Proxy.newProxyInstance(
      Fixture.class.getClassLoader(),new Class[]{ExecutorService.class},(p,m,a)->null);}
    void tick(){android.os.SystemClock.now+=1000;voice.getArbiter().tick();}
    void complete()throws Exception {
      for(int count=0;count<100;count++){
        tick();
        var tts=android.speech.tts.TextToSpeech.latest;
        if(spoken<tts.ids.size()){
          String id=tts.ids.get(spoken++);
          tts.listener.onStart(id);tts.listener.onDone(id);
        }else if(voice.getArbiter().getCurrent()==null&&voice.getArbiter().getQueued().isEmpty())return;
        else if(initialized && voice.getArbiter().getCurrent()!=null && voice.getArbiter().getCurrent().getParts().stream().anyMatch(p->p instanceof SpeechPart.Clip))return;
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
  static void quietEntryRegressions()throws Exception {
    quietEntryRegression(false);quietEntryRegression(true);
    Fixture repaired=new Fixture();
    put(repaired.activity,"mappingRepairNotice",KeyMapping.Companion.load("F2=MENU").repairNotice());
    call(repaired.activity,"onResume",NONE);repaired.complete();
    check(android.speech.tts.TextToSpeech.latest.spoken.equals(
      List.of("Saved key bindings were incomplete. Defaults restored.")),"repair outcome appended navigation tutorial");
    call(repaired.activity,"onPause",NONE);call(repaired.activity,"onResume",NONE);repaired.complete();
    check(android.speech.tts.TextToSpeech.latest.spoken.size()==1,"completed repair outcome repeated");
    System.out.println("PASS actual constructor/onCreate cold entry with ready/cold TTS, resumed Activity on all surfaces, page reloads and host transitions; explicit choices, completion gate, confirmation and error preserved (fake effects)");
  }
  static void quietEntryRegression(boolean coldSpeech)throws Exception {
    Fixture f=new Fixture(false,coldSpeech,true);
    f.mode(HostUx.Companion.getUNKNOWN());
    f.mode(ALLOWED);
    call(f.activity,"onResume",NONE);
    if(coldSpeech)android.speech.tts.TextToSpeech.latest.initialized();
    f.complete();
    check(android.speech.tts.TextToSpeech.latest.spoken.isEmpty(),"cold entry narrated navigation");
    for(PadTab destination:PadTabs.INSTANCE.getALL()){
      call(f.activity,"showView",new Class[]{PadTab.class},destination);f.complete();
      check(android.speech.tts.TextToSpeech.latest.spoken.isEmpty(),"incidental surface change spoke: "+destination);
      // A page reload is incidental too; the real page-start/finish callbacks must stay quiet.
      if(destination!=PadTab.DIAGNOSTICS){
        var web=(android.webkit.WebView)get(f.pad,"web");int starts=android.webkit.WebView.starts,finishes=android.webkit.WebView.finishes;
        String nonce=(String)get(f.pad,"digestPageNonce");web.loadUrl(web.getUrl());
        check(android.webkit.WebView.starts==starts+1&&android.webkit.WebView.finishes==finishes+1,
          "reload did not call installed production page client");
        check(!nonce.equals(get(f.pad,"digestPageNonce")),"production pageStarted did not rotate nonce");
        f.complete();
      }
      for(HostUx ux:List.of(HostUx.Companion.getPARKED(),ALLOWED,HostUx.Companion.getUNKNOWN(),ALLOWED)){
        f.mode(ux);f.complete();
        call(f.activity,"onPause",NONE);call(f.activity,"onResume",NONE);f.complete();
        check(android.speech.tts.TextToSpeech.latest.spoken.isEmpty(),"mode/resume narrated "+destination+
          ": "+android.speech.tts.TextToSpeech.latest.spoken);
      }
    }
    call(f.activity,"showView",new Class[]{PadTab.class},PadTab.PAD);
    f.tap();f.complete();
    var tts=android.speech.tts.TextToSpeech.latest;
    check(tts.spoken.equals(List.of("Agent Pad")),"explicit menu must read only its choice: "+tts.spoken);
    int before=tts.spoken.size();
    call(f.activity,"onPause",NONE);call(f.activity,"onResume",NONE);f.complete();
    check(tts.spoken.size()==before,"resume repeated an open menu choice");
    check(!((android.widget.Button)get(f.activity,"menuChoose")).enabled,"resume retained stale choice admission");
    f.ui("menuChoose");check(get(f.activity,"tab")==PadTab.PAD,"unheard resumed choice applied");
    f.ui("menuNext");f.complete();f.ui("menuChoose");f.complete();
    check(get(f.activity,"tab")==PadTab.WINGMAN,"explicit menu unusable after quiet resume");
    check(tts.spoken.subList(before,tts.spoken.size()).equals(List.of("Wingman","Wingman")),
      "explicit choice/brief confirmation changed: "+tts.spoken);
    call(f.activity,"sayAction",new Class[]{String.class},"Action failed. Retry.");f.complete();
    check(tts.spoken.get(tts.spoken.size()-1).equals("Action failed. Retry."),"brief error muted");
    check(f.activity.requests==0&&!f.pad.recordingLive()&&!f.controls.locked(android.os.SystemClock.now),
      "lifecycle/navigation caused a permission or capture effect");
  }
  static void nativeRegressions()throws Exception {
    quietEntryRegressions();
    Fixture f=new Fixture();
    check(f.button.text.equals("App menu")&&f.button.description.equals("App menu"),"ambiguous entry label");
    check(f.menuViews.children.size()==5,"production menu subtree omitted controls");
    for(String field:List.of("menuNext","menuChoose","menuCancel")){
      var view=(android.widget.Button)get(f.activity,field);
      check(view.text.equals(field.substring(4))&&view.description.equals(view.text),"inaccessible control "+field);
    }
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
    call(f.activity,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("recording","","",""));
    check(!f.button.enabled&&!f.button.performClick(),"recording entry must be disabled");
    call(f.activity,"beginDrivingNavigation",NONE); // Handler must ALSO refuse even without the View guard.
    check(!((SpokenActions)get(f.activity,"spokenActions")).getOpen(),"Navigation defeated recording lock");
    call(f.activity,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("stopped","","",""));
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
    lockRefreshRegressions();
    enrollmentControlRegressions();
    legacyDeliveryRegressions();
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
      new HostUx(true,HostUx.LIMIT_CONTENT,0,4,1),new HostUx(true,HostUx.LIMIT_STRING_LENGTH,4,0,0),
      new HostUx(true,HostUx.LIMIT_STRING_LENGTH,0,0,0),new HostUx(true,HostUx.LIMIT_STRING_LENGTH,-1,0,0))){
      f.mode(ux);f.ui("menuChoose");f.ui("menuNext");
      check(f.button.visibility==8,"host limits ignored");
      check(((android.widget.Button)get(f.activity,"menuNext")).visibility==8,"restricted host exposes controls");
      check(((android.widget.TextView)get(f.activity,"menuSelection")).visibility==8,"unknown label budget exposes text");
    }
    f.mode(new HostUx(true,HostUx.NO_SETUP,0,0,0));check(f.button.visibility==0,"inactive zero label limit refused");
    f.mode(new HostUx(true,HostUx.LIMIT_STRING_LENGTH,8,0,0));check(f.button.visibility==0,"known sufficient label limit refused");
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
    check(!allSpeech.contains("Next changes the option"),"menu appended unsolicited tutorial");
    check(f.activity.requests==0&&!f.pad.recordingLive(),"UI exploration caused a private effect");
    System.out.println("PASS production App menu subtree: no-key Next/Choose/Cancel, visible selection, concise speech, interrupted readback, stale clicks, host limits and arming (fake effects only)");
  }
  static void lockRefreshRegressions()throws Exception {
    for(String terminal:List.of("stopped","cancelled","failed","silent","focus_idle","ready")){
      Fixture f=new Fixture();f.mode(ALLOWED);
      f.bridge("padEvent","{\"t\":\"recording\"}");
      check(!f.button.enabled,"recording start left App menu visually enabled");
      f.mode(ALLOWED);check(!f.button.enabled,"host callback lost recording lock");
      f.bridge("padEvent","{\"t\":\""+terminal+"\",\"reason\":\"permission_granted_retry\"}");
      check(!f.controls.locked(android.os.SystemClock.now)&&f.button.enabled,"App menu stranded after "+terminal);
      f.tap();check(((SpokenActions)get(f.activity,"spokenActions")).getOpen(),"post-"+terminal+" no-key entry failed");
      f.ui("menuCancel");check(f.activity.requests==0&&!f.pad.recordingLive(),"lock fixture produced effects");
    }
    Fixture f=new Fixture();f.play(); // actual default mapped idle capture arming, no recorder in this fake page
    check(f.controls.arming(android.os.SystemClock.now)&&!f.button.enabled,"arming did not disable subtree");
    android.os.SystemClock.now+=DriveControls.ARMING_MAX_MS+1;
    var timers=(android.os.Handler)get(f.activity,"main"); // Diagnostic cleanup must not erase this expiry refresh.
    for(Runnable r:new ArrayList<>(timers.delayed))r.run();
    check(f.button.enabled,"arming expiry did not restore control");
    f.tap();f.ui("menuCancel");
    call(f.activity,"executeAction",new Class[]{String.class},"mic-probe");
    check(get(f.activity,"diagnosticArming").equals(true)&&!f.button.enabled,"diagnostic arming remained enabled");
    call(f.activity,"cancelDiagnostic",new Class[]{String.class,String.class},"fixture cancel","fixture");
    check(f.button.enabled,"diagnostic cancellation stranded menu");
    f.activity.permission=-1;f.mode(HostUx.Companion.getPARKED());
    check(!f.button.enabled,"microphone offer left entry enabled");
    call(f.activity,"cancelMicrophoneOffer",NONE);
    check(f.button.enabled,"microphone offer cancellation stranded entry");
    check(f.activity.requests==0&&!f.pad.recordingLive(),"lock transitions captured or requested consent");
    for(int grant:List.of(-1,0)){
      Fixture pending=new Fixture();pending.activity.permission=-1;
      pending.bridge("beginCapture","fixture-permission","Fixture");
      check(pending.activity.requests==1&&pending.pad.recordingLive(),"fake pending permission not established");
      call(pending.activity,"refreshAppMenuControls",NONE);check(!pending.button.enabled,"pending permission did not lock menu");
      pending.activity.permission=grant;
      pending.activity.onRequestPermissionsResult(pending.activity.requestCode,new String[]{"android.permission.RECORD_AUDIO"},new int[]{grant});
      check(!pending.pad.recordingLive()&&pending.button.enabled,"permission result stranded App menu: "+grant);
    }
    System.out.println("PASS actual Activity capture/arming/host/permission transitions refresh App menu; terminal and expiry recovery, guards retained (fake effects)");
  }
  static void legacyDeliveryRegressions()throws Exception {
    Fixture f=new Fixture();
    ((android.webkit.WebView)get(f.pad,"web")).loadUrl("https://agent-pad.delo.sh/?surface=wingman");
    for(String invalidation:List.of("replay","cancel-post","selection-post","page-lifetime")){
      f.pad.control(DriveAction.MENU,"fixture");f.bridge("speakUi","Summary for Alpha");f.complete();
      String token=(String)get(f.pad,"navigationToken"), nonce=(String)get(f.pad,"digestPageNonce");
      check(token!=null,"legacy readback not admitted");
      f.pad.confirmPageMenu();
      check(!(boolean)call(f.bridge(),"consumeLegacyMenuConfirmation",new Class[]{String.class,String.class},"wrong-page",token),
        "foreign nonce consumed claim");
      if(invalidation.equals("replay")){
        check((boolean)call(f.bridge(),"consumeLegacyMenuConfirmation",new Class[]{String.class,String.class},nonce,token),"current claim refused");
      }else if(invalidation.equals("page-lifetime")){
        f.pad.invalidateNavigation();
      }else{
        f.activity.deferUi=true;
        if(invalidation.equals("cancel-post"))f.bridge("padEvent","{\"t\":\"menu_state\",\"reason\":\"closed\"}");
        else f.bridge("speakUi","Another selection");
      }
      check(!(boolean)call(f.bridge(),"consumeLegacyMenuConfirmation",new Class[]{String.class,String.class},nonce,token),
        "legacy claim survived replay/invalidation before queued UI: "+invalidation);
      f.activity.deferUi=false;
      for(Runnable r:new ArrayList<>(f.activity.ui))r.run();
      f.activity.ui.clear();
    }
    check(f.activity.requests==0&&!f.pad.recordingLive(),"legacy fencing produced private effects");
    System.out.println("PASS actual legacy native delivery fence: current nonce, one use, replay, cancellation/selection before queued UI, page invalidation (fake effects)");
  }
  static void enrollmentControlRegressions()throws Exception {
    for(String scenario:List.of("choose","unheard","interrupted","stale-context","cancel-reopen","pause-reopen","other-owner","other-speech","other-selection",
        "next-owner","previous-owner","rotary-next-owner","rotary-previous-owner",
        "next-generic","previous-generic","rotary-next-generic","rotary-previous-generic","next-stale")){
      Fixture f=new Fixture();
      Object access=ReviewBoundaryProbe.unavailableAccess(), coordinator=get(access,"coordinator");
      // Fresh in-memory custody. No file, key, network or enrollment action runs.
      CredentialRecord record=(CredentialRecord)java.lang.reflect.Proxy.newProxyInstance(f.getClass().getClassLoader(),
        new Class[]{CredentialRecord.class},(p,m,a)->{if(m.getName().equals("read"))return null;throw new AssertionError("unexpected storage write");});
      CredentialCipher cipher=(CredentialCipher)java.lang.reflect.Proxy.newProxyInstance(f.getClass().getClassLoader(),
        new Class[]{CredentialCipher.class},(p,m,a)->{if(m.getName().equals("exists"))return false;throw new AssertionError("unexpected key use");});
      put(coordinator,"store",new EncryptedCredentialStore(record,cipher,record,record));
      put(f.activity,"nativeAccess$delegate",kotlin.LazyKt.lazy(()->access));
      ReviewBoundaryProbe.productionEnrollmentWheel(f.activity);
      List<Runnable> enrollmentEffects=new ArrayList<>();
      ExecutorService worker=(ExecutorService)java.lang.reflect.Proxy.newProxyInstance(f.getClass().getClassLoader(),
        new Class[]{ExecutorService.class},(p,m,a)->{if(m.getName().equals("execute"))enrollmentEffects.add((Runnable)a[0]);return null;});
      put(f.activity,"enrollmentWorker",worker); // Capture intent only. NEVER run the action.
      f.tap();f.complete();f.ui("menuNext");f.complete();f.ui("menuChoose");
      var menu=(SpokenActions)get(f.activity,"spokenActions");
      String speechId=(String)get(f.activity,"enrollmentGuidanceId");
      check(speechId!=null&&!menu.getOpen(),"enrollment did not wait for guidance");
      var callback=(kotlin.jvm.functions.Function0<?>)((Map<?,?>)get(f.voice,"heardCallbacks")).get(speechId);
      var choose=(android.widget.Button)get(f.activity,"menuChoose");
      if(scenario.equals("interrupted")){
        f.voice.getArbiter().focusLost(speechId,"fixture_interruption",false);
        f.complete();callback.invoke();
      }else if(scenario.equals("stale-context")){
        put(get(coordinator,"controller"),"view",new EnrollmentView(EnrollmentPhase.PENDING,"00123456"));
        f.complete();
      }else if(!scenario.equals("unheard"))f.complete();
      if(scenario.startsWith("next-")||scenario.startsWith("previous-")||scenario.startsWith("rotary-")){
        var original=menu.getSelected();
        if(scenario.startsWith("rotary-next-"))f.rotary(1);
        else if(scenario.startsWith("rotary-previous-"))f.rotary(-1);
        else if(scenario.startsWith("previous-"))f.key(Keys.DPAD_LEFT); // Previous, not the nominated two-key Confirm
        else f.ui("menuNext");
        String freshId=(String)get(f.activity,"enrollmentGuidanceId");
        var freshCallback=(kotlin.jvm.functions.Function0<?>)((Map<?,?>)get(f.voice,"heardCallbacks")).get(freshId);
        if(scenario.endsWith("-generic")){
          // Complete the NEW generic cue after navigation, not just the immediate pre-readback negative.
          // Retain the old selected item but put it in a foreign list, as a generic menu would.
          menu.enter(List.of(original));
          call(f.activity,"announceMenuSelection",new Class[]{String.class},original.getLabel());
          f.complete();
          check(get(f.activity,"navigationMenuReady").equals(true),"generic cue was not actually completed");
          check(!choose.enabled,"generic cue exposed enrollment Choose: "+scenario);
          f.ui("menuChoose");
          call(f.activity,"menuInput",new Class[]{DriveAction.class},DriveAction.TOGGLE_RECORD);
          check(enrollmentEffects.isEmpty()&&!get(f.activity,"enrollmentBusy").equals(true),
            "generic cue authorized enrollment after navigation: "+scenario);
          if(freshCallback!=null)freshCallback.invoke(); // cancelled owner cue may not adopt this foreign list
          check(!choose.enabled,"late owner guidance admitted foreign generic selection");
          // Recover through the real no-key App menu, not by fabricating admission.
          f.tap();f.complete();f.ui("menuNext");f.complete();f.ui("menuChoose");
        }else{
          check(freshId!=null&&!freshId.equals(speechId),"navigation did not reacquire owner guidance: "+scenario);
          check(!choose.enabled||choose.visibility==8,"navigation admitted enrollment before fresh guidance");
          callback.invoke(); // old completed guidance cannot reopen/admit the replacement
          check(!menu.getOpen(),"stale owner callback reopened the navigation selection");
          if(scenario.equals("next-stale")){
            put(get(coordinator,"controller"),"view",new EnrollmentView(EnrollmentPhase.PENDING,"00123456"));
            f.complete();
            check(!menu.getOpen(),"changed snapshot admitted old navigation guidance");
            call(f.activity,"menuInput",new Class[]{DriveAction.class},DriveAction.TOGGLE_RECORD);
            check(enrollmentEffects.isEmpty(),"stale navigation guidance queued enrollment");
            call(f.activity,"openEnrollmentActions",new Class[]{EnrollmentSnapshot.class},call(coordinator,"snapshot",NONE));
          }
        }
        f.complete();
        check(choose.enabled&&menu.getSelected().equals(original),"fresh owner guidance lost exact current selection");
        check(get(f.activity,"navigationMenuReady").equals(false),"owner guidance borrowed generic readiness");
        f.ui("menuChoose");f.ui("menuChoose");
        check(enrollmentEffects.size()==1&&get(f.activity,"enrollmentBusy").equals(true),
          "fresh navigation guidance did not capture exactly one intent: "+scenario);
      }else if(scenario.equals("choose")){
        check(menu.getSelected().getId().equals("enrollment-start")&&choose.enabled&&choose.visibility==0,
          "completed current enrollment guidance did not enable real no-key Choose");
        check(get(f.activity,"navigationMenuReady").equals(false),"enrollment borrowed generic readiness");
        f.ui("menuChoose");f.ui("menuChoose");
        check(enrollmentEffects.size()==1&&get(f.activity,"enrollmentBusy").equals(true),"no-key enrollment intent missing/duplicated");
      }else{
        if(scenario.equals("cancel-reopen")||scenario.equals("pause-reopen")){
          if(scenario.equals("cancel-reopen"))f.ui("menuCancel");
          else call(f.activity,"onPause",NONE);
          put(f.activity,"resumed",true);
          call(f.activity,"openEnrollmentActions",new Class[]{EnrollmentSnapshot.class},
            call(coordinator,"snapshot",NONE));
          callback.invoke(); // stale completed guidance must not lend readiness to its successor
        }else if(scenario.equals("other-owner")){
          menu.enter(List.of(new SpokenActions.Item("enrollment-start","Start enrollment"))); // identical values, different owner
          call(f.activity,"recomputeNavigation",NONE);
          // Even a fully completed generic readback on the same route cannot lend owner admission.
          call(f.activity,"announceMenuSelection",new Class[]{String.class},"Start enrollment");f.complete();
        }else if(scenario.equals("other-speech")){
          call(f.activity,"sayAction",new Class[]{String.class},"Unrelated status");f.complete();
        }else if(scenario.equals("other-selection")){
          f.ui("menuNext"); // the single-item selection still needs its NEW readback
        }
        check(!choose.enabled||choose.visibility==8,"unheard/stale/foreign enrollment exposed Choose: "+scenario);
        f.ui("menuChoose");
        call(f.activity,"menuInput",new Class[]{DriveAction.class},DriveAction.TOGGLE_RECORD); // bypass fake View, retain handler guard
        check(enrollmentEffects.isEmpty()&&!get(f.activity,"enrollmentBusy").equals(true),"stale enrollment executed: "+scenario);
        if(scenario.equals("cancel-reopen")||scenario.equals("pause-reopen")){
          f.complete();check(choose.enabled,"fresh reopened guidance failed");
          f.ui("menuChoose");check(enrollmentEffects.size()==1,"fresh reopened selection did not execute once");
        }
      }
      check(f.activity.requests==0&&!f.pad.recordingLive(),"enrollment exploration produced private effects");
    }
    System.out.println("PASS production enrollment guidance + real no-key controls: exact owned/current one-use intent; Next/Previous/rotary owner reacquisition, completed generic cue refusal, stale/cancel/pause/reopen/foreign-owner negatives; worker effects captured, not run");
  }
  static String b64(String s){return Base64.getEncoder().encodeToString(s.getBytes(StandardCharsets.UTF_8));}
  static String unb64(String s){return new String(Base64.getDecoder().decode(s),StandardCharsets.UTF_8);}
  public static void main(String[] args)throws Exception {
    Fixture f=new Fixture(args.length>0 && args[0].equals("old"),false,System.getenv("HOLOC159_LIFECYCLE")!=null);
    Object playback=null;
    if(System.getenv("HOLOC159_LIFECYCLE")!=null){
      var ctor=Class.forName("sh.delo.holocene.auto.LifecyclePlaybackFixture").getDeclaredConstructor(SpeechHost.class,AgentPadHost.class);
      ctor.setAccessible(true);playback=ctor.newInstance(f.voice,f.pad);
    }
    if(System.getenv("HOLOC159_LIFECYCLE")==null)android.webkit.WebView.wire.clear();
    System.out.println("READY");System.out.flush();
    try(var input=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))){
      for(String line;(line=input.readLine())!=null;){
        String[] encoded=line.split("\t",-1);String[] a=new String[encoded.length];
        a[0]=encoded[0];for(int i=1;i<a.length;i++)a[i]=unb64(encoded[i]);
        switch(a[0]){
          case "surface" -> call(f.activity,"showView",new Class[]{PadTab.class},PadTab.valueOf(a[1]));
          case "reload" -> {var web=(android.webkit.WebView)get(f.pad,"web");web.loadUrl(web.getUrl());}
          case "nativeCall" -> {
            check(playback!=null,"playback RPC requires lifecycle fixture");
            check(Set.of("privateSpeechAdmission","offerGovernedSummary","cancelGovernedSummary","selectDigest",
              "refreshDigest","clearDigest","interruptSummary","playSummary","playReply","stopReply","offerGovernedReply","cancelGovernedReply").contains(a[1]),"unsupported playback RPC");
            f.bridge(a[1],Arrays.copyOfRange(a,2,a.length));
            call(playback,"settle",NONE);
          }
          case "audioComplete" -> {call(playback,"complete",new Class[]{int.class},Integer.parseInt(a[1]));}
          case "audioSnapshot" -> {
            call(playback,"settle",NONE);
            System.out.println("OUT\t"+b64("audio\t"+call(playback,"count",NONE)+"\t"+
              call(playback,"encoded",NONE)+"\t"+call(playback,"metadata",new Class[]{boolean.class},false)+"\t"+
              call(playback,"metadata",new Class[]{boolean.class},true)+"\t"+call(playback,"replyKey",NONE)+"\t"+
              call(playback,"getRequests",NONE)));
            for(int i=0;i<(int)call(playback,"count",NONE);i++)
              System.out.println("OUT\t"+b64("clip\t"+i+"\t"+call(playback,"starts",new Class[]{int.class},i)));
          }
          case "speechSnapshot" -> System.out.println("OUT\t"+b64("spoken\t"+
            new org.json.JSONArray(android.speech.tts.TextToSpeech.latest.spoken)+"\t"+
            android.webkit.WebView.starts+"\t"+android.webkit.WebView.finishes));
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
          case "consumeLegacy" -> System.out.println("OUT\t"+b64("legacyConsumed\t"+
            call(f.bridge(),"consumeLegacyMenuConfirmation",new Class[]{String.class,String.class},a[1],a[2])));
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
        if(playback!=null)call(playback,"settle",NONE);
        for(String wire:android.webkit.WebView.wire)System.out.println("OUT\t"+b64(wire));
        android.webkit.WebView.wire.clear();
        System.out.println("DONE\t"+b64(f.state()));System.out.flush();
      }
    }
  }
}
