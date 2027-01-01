import java.lang.reflect.*;
import java.nio.file.*;
import java.util.*;
import sun.misc.Unsafe;
import kotlin.Unit;
import sh.delo.holocene.auto.*;

/** Executes candidate bytecode, with framework clock/output/resources stubbed; NOT Android/Honda proof. */
public class ReviewBoundaryProbe {
  static Unsafe U;
  static { try { var f=Unsafe.class.getDeclaredField("theUnsafe"); f.setAccessible(true); U=(Unsafe)f.get(null); } catch(Exception e){throw new RuntimeException(e);} }
  static Object alloc(Class<?> c)throws Exception{Object o=U.allocateInstance(c);if(c==MainActivity.class){put(o,"microphoneReadiness",new MicrophoneReadiness());put(o,"nativeAccess$delegate",kotlin.LazyKt.lazy(()->{try{return fixtureNativeAccess();}catch(Exception e){throw new RuntimeException(e);}}));put(o,"enrollmentWheel$delegate",kotlin.LazyKt.lazy(()->{try{var ctor=Class.forName("sh.delo.holocene.auto.EnrollmentWheelCoordinator").getDeclaredConstructors()[0];ctor.setAccessible(true);return ctor.newInstance(get(o,"spokenActions"),(kotlin.jvm.functions.Function2<String,kotlin.jvm.functions.Function0<Unit>,Unit>)(text,heard)->Unit.INSTANCE,(kotlin.jvm.functions.Function0<Unit>)()->Unit.INSTANCE);}catch(Exception e){throw new RuntimeException(e);}}));}if(c==AgentPadHost.class){put(o,"driveReplies",DriveReplyPort.None.INSTANCE);put(o,"driveMemoSent",(kotlin.jvm.functions.Function0<Unit>)()->Unit.INSTANCE);}return o;}
  static Object fixtureNativeAccess()throws Exception {
    Object access=alloc(Class.forName("sh.delo.holocene.auto.AutoNativeAccess"));Object coordinator=alloc(Class.forName("sh.delo.holocene.auto.EnrollmentCoordinator"));Object controller=alloc(Class.forName("sh.delo.holocene.auto.AutoEnrollmentController"));
    Class<?> view=Class.forName("sh.delo.holocene.auto.EnrollmentView"),phase=Class.forName("sh.delo.holocene.auto.EnrollmentPhase"),resolver=Class.forName("sh.delo.holocene.auto.CredentialResolver");
    var ctor=view.getDeclaredConstructors()[0];ctor.setAccessible(true);put(controller,"view",ctor.newInstance(Enum.valueOf((Class)phase,"IDLE"),null));
    var credential=DeviceCredential.class.getDeclaredConstructor(String.class,String.class);credential.setAccessible(true);Object fake=credential.newInstance("fixture","synthetic");
    put(coordinator,"resolver",Proxy.newProxyInstance(ReviewBoundaryProbe.class.getClassLoader(),new Class[]{resolver},(p,m,a)->fake));put(coordinator,"controller",controller);put(access,"coordinator",coordinator);return access;
  }
  static void put(Object o,String n,Object v)throws Exception{var f=o.getClass().getDeclaredField(n);f.setAccessible(true);f.set(o,v);}
  static Object get(Object o,String n)throws Exception{var f=o.getClass().getDeclaredField(n);f.setAccessible(true);return f.get(o);}
  static Object invoke(Object o,String n,Class<?>[] t,Object...a)throws Exception{var m=o.getClass().getDeclaredMethod(n,t);m.setAccessible(true);return m.invoke(o,a);}
  static void check(boolean condition,String message){if(!condition)throw new AssertionError(message);}
  static SpeechHost voice()throws Exception {
    SpeechHost v=new SpeechHost(new android.content.Context());
    SpeechArbiter.Output out=(SpeechArbiter.Output)Proxy.newProxyInstance(ReviewBoundaryProbe.class.getClassLoader(),new Class[]{SpeechArbiter.Output.class},(p,m,a)->null);
    SpeechArbiter arbiter=new SpeechArbiter(()->android.os.SystemClock.now,out,()->android.os.SystemClock.now);
    put(v,"arbiter",arbiter);put(v,"heardCallbacks",new HashMap<String,Object>());put(v,"main",new android.os.Handler());put(v,"privateAdmission",new PrivateAdmission());
    Object focus=alloc(Class.forName("sh.delo.holocene.auto.RecordingFocus"));put(focus,"audio",new android.media.AudioManager());put(focus,"main",new android.os.Handler());put(v,"recordingFocus",focus);
    return v;
  }
  static AgentPadHost pad(SpeechHost speech)throws Exception{
    AgentPadHost p=(AgentPadHost)alloc(AgentPadHost.class);
    android.app.Activity activity=(android.app.Activity)alloc(android.app.Activity.class);activity.ui=new ArrayList<>();put(p,"activity",activity);put(p,"speech",speech);
    put(p,"state",new PadState());put(p,"capture",alloc(FocusCapture.class));
    put(p,"legacyMenuConfirmation",new java.util.concurrent.atomic.AtomicReference<>());
    put(p,"cancelledAttempts",new LinkedHashSet<String>());put(p,"webPermissionResults",new LinkedHashSet<String>());put(p,"microphoneConsent",new MicrophoneConsent());put(p,"digestPageNonce","fixture-page");
    NativeRecorder rec=(NativeRecorder)alloc(NativeRecorder.class);put(rec,"handler",new android.os.Handler());put(p,"recorder",rec);
    return p;
  }
  static Object bridge(AgentPadHost p)throws Exception{
    var c=Class.forName("sh.delo.holocene.auto.AgentPadHost$NativeBridge").getDeclaredConstructors()[0];c.setAccessible(true);return c.newInstance(p);
  }
  static void capture()throws Exception{
    SpeechHost speech=voice();AgentPadHost p=pad(speech);Object bridge=bridge(p);
    for(String phase:List.of("permission","arming","live-before-js-ack")){
      put(p,"captureAttempt","attempt:"+phase);put(p,"correlatedCapture",true);
      PadState state=(PadState)get(p,"state");state.webShown();
      if(phase.equals("permission"))state.requestNative();
      if(phase.equals("arming")){put(p,"announcing",true);speech.getArbiter().arm(null,()->Unit.INSTANCE);}
      android.media.MediaRecorder hardware=null;
      if(phase.startsWith("live")){
        hardware=new android.media.MediaRecorder();put(get(p,"recorder"),"rec",hardware);state.setMicLive(true);speech.getArbiter().recordingStarted();
        Path file=Files.createTempFile(Path.of(System.getenv("TMPDIR")),"discard-",".ogg");Files.writeString(file,"cancelled fixture bytes");put(get(p,"recorder"),"file",file.toFile());
      }
      invoke(bridge,"cancelCapture",new Class[]{String.class},"attempt:"+phase);
      check(!p.recordingLive(),"mic survived "+phase);check(!((NativeRecorder)get(p,"recorder")).getActive(),"recorder survived");
      check(speech.getArbiter().getMic()==SpeechArbiter.Mic.IDLE,"focus/mic not released");
      if(hardware!=null)check(hardware.stopped&&hardware.released,"hardware resource not discarded");
    }
    put(p,"captureAttempt","new:B");((PadState)get(p,"state")).setMicLive(true);
    android.media.MediaRecorder next=new android.media.MediaRecorder();put(get(p,"recorder"),"rec",next);speech.getArbiter().recordingStarted();
    invoke(bridge,"cancelCapture",new Class[]{String.class},"attempt:live-before-js-ack");
    check(p.recordingLive()&&!next.released,"stale cancel touched newer mic");
    invoke(bridge,"cancelCapture",new Class[]{String.class},"new:B");check(!p.recordingLive(),"new attempt not cancellable");
    System.out.println("PASS actual NativeBridge.cancelCapture -> native discard: permission, arming, live-before-JS-ack, resource release and stale-cancel/new-attempt isolation");
  }
  static void navigation()throws Exception{
    for(boolean session:List.of(false,true))for(PadTab tab:List.of(PadTab.WINGMAN,PadTab.PAD)){
      MainActivity a=(MainActivity)alloc(MainActivity.class);SpeechHost v=voice();AgentPadHost p=pad(v);
      put(a,"hostUx",HostUx.Companion.getUNKNOWN()); // Unsafe skips the production field initializer.
      DriveControls controls=new DriveControls();controls.setActive(true);
      put(a,"session",new DiagnosticSession());put(a,"controls",controls);put(a,"spokenActions",new SpokenActions());put(a,"voice",v);put(a,"pad",p);put(a,"showingPad",true);put(a,"tab",tab);
      invoke(a,"perform",new Class[]{DriveResult.class},new DriveResult(true,DriveAction.MENU,null));
      invoke(a,"perform",new Class[]{DriveResult.class},new DriveResult(true,DriveAction.CANCEL,null));
      if(tab==PadTab.PAD)invoke(a,"executeAction",new Class[]{String.class},"page");
      for(int i=0;i<3;i++){
        long t=2000+i*1000;
        DriveResult result;
        if(session)result=controls.onCommand(Keys.ENTER,t);
        else{result=controls.onKeyDown(Keys.ENTER,0,t);controls.onKeyUp(Keys.ENTER,t+10);}
        check(result.getAction()==DriveAction.TOGGLE_RECORD,"confirm refused");
        invoke(a,"perform",new Class[]{DriveResult.class},result);
        check(!controls.locked(t+100),"non-record confirm falsely armed "+tab+" session="+session);
        check(controls.onCommand(Keys.MEDIA_NEXT,t+200).getAction()==DriveAction.SELECT_NEXT,"next locked");
        check(controls.onCommand(Keys.F2,t+300).getAction()==DriveAction.MENU,"menu locked");
      }
      invoke(a,"executeAction",new Class[]{String.class},"page");
      check(controls.getNavigating(),"page handoff lost navigation");
      controls.onPadEvent("recording");invoke(a,"executeAction",new Class[]{String.class},"page");check(controls.locked(10000),"recompute cleared real mic lock");
    }
    System.out.println("PASS compiled MainActivity.perform/executeAction: native menu Cancel and page handoff -> Wingman/Pad non-record confirm -> next/menu, window and session-shaped DriveControls routes");
  }
  static void tail()throws Exception{
    tailCase(true);tailCase(false);
  }
  static void tailCase(boolean privateReadback)throws Exception{
    SpeechHost v=voice();DriveFeedback f=(DriveFeedback)alloc(DriveFeedback.class);
    android.os.Handler handler=new android.os.Handler();android.speech.tts.TextToSpeech engine=new android.speech.tts.TextToSpeech();
    put(f,"main",handler);put(f,"tts",engine);put(f,"ready",true);put(f,"queued",new ArrayList<>());put(f,"callbacks",new HashMap<>());put(f,"strictCallbacks",new HashSet<>());put(f,"unfocused",new HashSet<>());
    put(f,"focus",alloc(android.media.AudioFocusRequest.class));put(f,"audio",new android.media.AudioManager());put(v,"feedback",f);
    List<String> phases=new ArrayList<>();put(v,"onPrivatePhase",(kotlin.jvm.functions.Function2<String,String,Unit>)(id,phase)->{phases.add(phase);return Unit.INSTANCE;});
    String text=(privateReadback ? "word boundary exact text. " : "Privacy policy. Microphone consent is required. Captures are not sent until explicitly stopped. ").repeat(30);List<SpeechPart> parts=UiReadback.INSTANCE.parts(text);
    String joined=parts.stream().map(p->((SpeechPart.Say)p).getText()).reduce("",String::concat);check(joined.equals(text),"parts lost words");
    Utterance u=new Utterance("private:slow",SpeechKind.CUE,parts,null,0,null,Long.MAX_VALUE,false,0,null,null,true);
    if(!privateReadback){
      MainActivity activity=(MainActivity)alloc(MainActivity.class);put(activity,"voice",v);
      invoke(activity,"sayAction",new Class[]{String.class},text);
      u=v.getArbiter().getCurrent();check(u!=null&&!u.getPrivateReadback(),"public policy readback not ordinary cue");
    }
    put(v.getArbiter(),"current",u);v.getArbiter().setPrivateAllowed(()->true);android.os.SystemClock.now=1000;
    v.play(u);check(engine.spoken.size()==1,"first part not played");
    // The cut is proportional to the first part (HOLOC-95 N2): one millisecond before it the engine is still left to finish.
    long budget=SpeechTail.INSTANCE.speechMaxMs(((SpeechPart.Say)parts.get(0)).getText().length(),SpeechTail.SPEECH_CAP_MS);
    check(((SpeechPart.Say)parts.get(0)).getText().length()>100,"probe chunk too short to prove the flat 10 s cut");
    android.os.SystemClock.now=11500;handler.delayed.get(0).run();check(!engine.stopped,"a long readback chunk was cut at the old flat 10 s (N2)");
    android.os.SystemClock.now=1000+budget-1;handler.delayed.get(handler.delayed.size()-1).run();check(!engine.stopped,"cut before its proportional budget: "+budget);
    android.os.SystemClock.now=1000+budget;handler.delayed.get(handler.delayed.size()-1).run();
    check(engine.stopped,"hard watchdog did not stop slow engine");check(engine.spoken.size()==1,"advanced over unconfirmed remainder");
    if(privateReadback)check(phases.equals(List.of("incomplete")),"unsupported completion: "+phases);
    check(v.getArbiter().getCurrent()!=u,"incomplete readback never ended failure");
    check(v.getArbiter().getCurrent()!=null&&v.getArbiter().getCurrent().getParts().stream().anyMatch(p->p instanceof SpeechPart.Say&&((SpeechPart.Say)p).getText().contains("Readback incomplete. Retry")),"missing truthful incomplete/retry cue");
    System.out.println("PASS "+(privateReadback?"private":"public MainActivity policy")+" actual SpeechHost -> DriveFeedback slow TTS watchdog: hard CUT, incomplete not ended, no advance over unconfirmed suffix; exact original parts retained for explicit retry");
  }
  static void armingFallback()throws Exception {
    SpeechHost v=voice();DriveFeedback f=(DriveFeedback)alloc(DriveFeedback.class);
    android.os.Handler handler=new android.os.Handler();android.speech.tts.TextToSpeech engine=new android.speech.tts.TextToSpeech();
    put(f,"main",handler);put(f,"tts",engine);put(f,"ready",true);put(f,"queued",new ArrayList<>());put(f,"callbacks",new HashMap<>());put(f,"strictCallbacks",new HashSet<>());put(f,"unfocused",new HashSet<>());
    put(f,"audio",new android.media.AudioManager());put(v,"feedback",f);
    SpeechArbiter.Output output=(SpeechArbiter.Output)Proxy.newProxyInstance(ReviewBoundaryProbe.class.getClassLoader(),new Class[]{SpeechArbiter.Output.class},(p,m,args)->{if(m.getName().equals("play"))v.play((Utterance)args[0]);return null;});
    SpeechArbiter a=new SpeechArbiter(()->android.os.SystemClock.now,output,()->android.os.SystemClock.now);put(v,"arbiter",a);
    android.os.SystemClock.now=1000;boolean[] ready={false};
    v.arm(List.of(new SpeechPart.Say("Recording readiness prompt")),()->{ready[0]=true;return Unit.INSTANCE;});
    android.os.SystemClock.now=11000;handler.delayed.get(0).run();
    check(engine.stopped&&engine.spoken.size()==1,"arming watchdog did not cut engine first");
    // Drain only the existing quiet-tail callback (not the 15s arming watchdog).
    ((android.os.Handler)get(v,"main")).delayed.get(1).run();
    check(ready[0],"confirmed readback repair removed deliberate arming fallback/capture path");
    System.out.println("PASS actual SpeechHost.arm slow-TTS watchdog retains deliberate readiness fallback after hard CUT and speaker-tail wait, without claiming readback completion");
  }
  static void privateParts()throws Exception{
    SpeechHost v=voice(); DriveFeedback f=(DriveFeedback)alloc(DriveFeedback.class);
    android.speech.tts.TextToSpeech engine=new android.speech.tts.TextToSpeech();
    put(f,"main",new android.os.Handler());put(f,"tts",engine);put(f,"ready",true);put(f,"queued",new ArrayList<>());put(f,"callbacks",new HashMap<>());put(f,"strictCallbacks",new HashSet<>());put(f,"unfocused",new HashSet<>());
    put(f,"focus",alloc(android.media.AudioFocusRequest.class));put(f,"audio",new android.media.AudioManager());put(v,"feedback",f);
    PrivateAdmission gate=new PrivateAdmission();gate.update(true,true,List.of(new PrivateAdmission.Transition(2000,false),new PrivateAdmission.Transition(4000,true)));
    SpeechArbiter.Output output=(SpeechArbiter.Output)Proxy.newProxyInstance(ReviewBoundaryProbe.class.getClassLoader(),new Class[]{SpeechArbiter.Output.class},(proxy,m,args)->{
      if(m.getName().equals("play"))v.play((Utterance)args[0]);
      if(m.getName().equals("halt"))v.halt((Utterance)args[0],(String)args[1]);
      return null;
    });
    SpeechArbiter a=new SpeechArbiter(()->android.os.SystemClock.now,output,()->android.os.SystemClock.now);a.setPrivateAllowed(()->gate.allows(android.os.SystemClock.now));put(v,"arbiter",a);
    List<String> phases=new ArrayList<>();put(v,"onPrivatePhase",(kotlin.jvm.functions.Function2<String,String,Unit>)(id,phase)->{phases.add(phase);return Unit.INSTANCE;});
    String text="private full exact focus original and monitoring. ".repeat(15);
    Utterance u=new Utterance("private:parts",SpeechKind.CUE,UiReadback.INSTANCE.parts(text),null,0,null,Long.MAX_VALUE,false,0,null,null,true);
    android.os.SystemClock.now=1000;a.offer(u);check(engine.spoken.size()==1,"first private part missing");
    android.os.SystemClock.now=2000;invoke(f,"finished",new Class[]{String.class,boolean.class},"wheel-1",true);
    check(engine.spoken.size()==1,"expired exemption admitted next private part");check(a.getCurrent()==null,"private readback not held");check(phases.equals(List.of("held")),"wrong hold receipt");
    put(f,"focus",alloc(android.media.AudioFocusRequest.class));android.os.SystemClock.now=4000;a.privacyChanged();
    int partCount=u.getParts().size();
    for(int i=0;i<partCount;i++){put(f,"focus",alloc(android.media.AudioFocusRequest.class));invoke(f,"finished",new Class[]{String.class,boolean.class},"wheel-"+(2+i),true);}
    check(String.join("",engine.spoken.subList(1,engine.spoken.size())).equals(text),"resumed readback lost words");
    check(phases.equals(List.of("held","ended")),"private resume was not completed truthfully: "+phases);
    System.out.println("PASS actual SpeechHost/DriveFeedback/arbiter multi-part playback admission: expiry between completed parts admits no next part, holds, resumes exact complete request after release");
  }
  static AgentPadHost readyPad(SpeechHost speech)throws Exception {
    AgentPadHost p=pad(speech);put(p,"visible",true);put(p,"web",new android.webkit.WebView());put(p,"restrictions",HostUx.Companion.getPARKED());
    ((PadState)get(p,"state")).webShown();
    Object digest=alloc(PadDigestBridge.class);put(digest,"selection",new PadDigestSelection());put(digest,"stop",(kotlin.jvm.functions.Function0<Unit>)()->Unit.INSTANCE);put(p,"digestBridge",digest);
    Object focusBridge=alloc(SessionFocusBridge.class);put(focusBridge,"cancel",(kotlin.jvm.functions.Function0<Unit>)()->Unit.INSTANCE);put(p,"focusBridge",focusBridge);
    put(p,"recorder",invoke(p,"makeRecorder",new Class[]{}));
    return p;
  }
  static List<String> scripts(AgentPadHost p)throws Exception{return ((android.webkit.WebView)get(p,"web")).scripts;}
  static void autoStop()throws Exception {
    SpeechHost speech=voice();AgentPadHost p=readyPad(speech);Object b=bridge(p);
    android.app.Activity activity=(android.app.Activity)get(p,"activity");activity.permission=0;
    List<kotlin.jvm.functions.Function0<Unit>> starts=new ArrayList<>();
    p.setBeforeRecord((name,go)->{starts.add(go);return true;});
    invoke(b,"beginCapture",new Class[]{String.class,String.class},"limit:A","Alpha");starts.get(0).invoke();
    NativeRecorder rec=(NativeRecorder)get(p,"recorder");android.media.MediaRecorder a=android.media.MediaRecorder.latest;
    // Queue the actual host callback, then cancel A and start B before it executes.
    activity.deferUi=true;a.limit();activity.deferUi=false;
    invoke(b,"cancelCapture",new Class[]{String.class},"limit:A");
    invoke(b,"beginCapture",new Class[]{String.class,String.class},"limit:B","Beta");starts.get(1).invoke();
    android.media.MediaRecorder hardwareB=android.media.MediaRecorder.latest;
    for(Runnable r:activity.ui)r.run();a.limit();
    check(rec.getActive()&&!hardwareB.stopped,"late A autostop stopped B");
    check(scripts(p).stream().noneMatch(x->x.contains("__hnCaptureStopped(")),"cancelled A delivered bytes");
    hardwareB.limit();
    check(!rec.getActive()&&!p.recordingLive()&&hardwareB.stopped&&hardwareB.released,"v2 duration did not finish/release");
    check(rec.getLastSummary()!=null&&rec.getLastSummary().getSamples()>0,"autostop lost capture summary");
    var completions=scripts(p).stream().filter(x->x.contains("__hnCaptureStopped(")).toList();
    check(completions.size()==1&&completions.get(0).contains("limit:B")&&completions.get(0).contains("Zml4dHVyZS1vZ2c=")&&completions.get(0).contains("peak_dbfs"),"wrong duration result: "+completions);
    hardwareB.limit();check(scripts(p).stream().filter(x->x.contains("__hnCaptureStopped(")).count()==1,"duplicate completion");
    check(speech.getArbiter().getMic()==SpeechArbiter.Mic.IDLE,"autostop did not release mic/focus");
    System.out.println("PASS actual NativeRecorder max-duration listener -> host correlated result: exact B bytes/summary/release, queued/stale A cannot stop/deliver B, cancelled A never delivered");
  }
  static void legacyAndPermission()throws Exception {
    AgentPadHost p=readyPad(voice());Object b=bridge(p);android.app.Activity activity=(android.app.Activity)get(p,"activity");activity.permission=0;
    List<kotlin.jvm.functions.Function0<Unit>> starts=new ArrayList<>();p.setBeforeRecord((name,go)->{starts.add(go);return true;});
    invoke(b,"beginCapture",new Class[]{String.class,String.class},"v2:A","Alpha");int token=(int)get(p,"startToken");
    invoke(b,"startFor",new Class[]{String.class},"old page");invoke(b,"cancelStart",new Class[]{});invoke(b,"stop",new Class[]{});
    check((int)get(p,"startToken")==token&&get(p,"captureAttempt").equals("v2:A"),"legacy call mutated v2 arming token/owner");
    starts.get(0).invoke();android.media.MediaRecorder a=android.media.MediaRecorder.latest;
    invoke(b,"cancelStart",new Class[]{});invoke(b,"stop",new Class[]{});check(p.recordingLive()&&!a.stopped,"legacy call stopped v2 live mic");
    invoke(b,"cancelCapture",new Class[]{String.class},"v2:A");
    invoke(b,"startFor",new Class[]{String.class},"legacy");starts.get(1).invoke();a=android.media.MediaRecorder.latest;
    invoke(b,"cancelStart",new Class[]{});check(!p.recordingLive()&&a.stopped&&a.released,"legacy live-before-ack cancellation failed");
    check(scripts(p).stream().noneMatch(x->x.contains("__hnStopped(")),"legacy cancel used send path");
    activity.permission=-1;
    invoke(b,"beginCapture",new Class[]{String.class,String.class},"permission:A","Alpha");
    check(activity.requests==1&&activity.requestCode==3,"actual permission request not issued");
    invoke(b,"cancelCapture",new Class[]{String.class},"permission:A");
    invoke(b,"beginCapture",new Class[]{String.class,String.class},"permission:B","Beta");
    check(activity.requests==1&&get(p,"captureAttempt")==null,"B reused unresolved A dialog");
    check(scripts(p).stream().anyMatch(x->x.contains("permission:B")&&x.contains("permission_pending_retry")),"B was not explicitly refused for retry");
    activity.permission=0;p.onPermissionsResult(3,new int[]{0});
    check(!p.recordingLive()&&starts.size()==2,"old A grant implicitly armed B");
    check(scripts(p).stream().noneMatch(x->x.contains("permission:B")&&x.contains("permission_granted_retry")),"old grant falsely resolved B");
    invoke(b,"beginCapture",new Class[]{String.class,String.class},"permission:C","Beta");starts.get(2).invoke();
    p.onPermissionsResult(3,new int[]{0});check(get(p,"captureAttempt").equals("permission:C"),"duplicate stale grant cleared C");
    invoke(b,"cancelCapture",new Class[]{String.class},"permission:C");
    for(int grant:List.of(-1,0)){
      activity.permission=-1;String id="consent:"+grant;
      invoke(b,"beginCapture",new Class[]{String.class,String.class},id,"Alpha");p.onPermissionsResult(3,new int[]{grant});
      check(!p.recordingLive()&&starts.size()==3,"consent became Record");
      check(scripts(p).stream().anyMatch(x->x.contains(id)&&x.contains(grant==0?"permission_granted_retry":"permission_denied")),"wrong original permission completion");
    }
    put(p,"restrictions",HostUx.Companion.getUNKNOWN());int requests=activity.requests;
    invoke(b,"beginCapture",new Class[]{String.class,String.class},"noSetup:D","Alpha");
    check(!p.recordingLive()&&activity.requests==requests,"NO_SETUP requested consent/recorded");
    System.out.println("PASS compiled legacy start/cancelStart/stop isolation from v2 pending/live; legacy live-before-ack discard; permission A cancel/B refusal/stale grant/C retry/denial/consent-not-Record/NO_SETUP");
  }
  static void mappingUpdates()throws Exception {
    MainActivity a=(MainActivity)alloc(MainActivity.class);DriveControls c=new DriveControls(KeyMapping.Companion.fromStored("MEDIA_PREVIOUS=SELECT_PREV;ENTER=TOGGLE_RECORD;ESCAPE=CANCEL;LF2=MENU"));
    put(a,"controls",c);put(a,"voice",voice());put(a,"spokenActions",new SpokenActions());put(a,"tab",PadTab.DIAGNOSTICS);
    DriveSettings settings=(DriveSettings)alloc(DriveSettings.class);Map<String,String> stored=new HashMap<>();
    Object editor=Proxy.newProxyInstance(ReviewBoundaryProbe.class.getClassLoader(),new Class[]{android.content.SharedPreferences.Editor.class},(proxy,m,args)->{
      if(m.getName().equals("putString")){stored.put((String)args[0],(String)args[1]);return proxy;}return null;});
    Object prefs=Proxy.newProxyInstance(ReviewBoundaryProbe.class.getClassLoader(),new Class[]{android.content.SharedPreferences.class},(proxy,m,args)->m.getName().equals("edit")?editor:null);
    put(settings,"prefs",prefs);put(a,"settings",settings);
    invoke(a,"executeAction",new Class[]{String.class},"unbind-confirm:132:hold");
    check(c.getMapping().getLongEntries().isEmpty(),"last MENU not removed");
    check(c.getMapping().navigationGuidance().contains("MEDIA_PREVIOUS")&&!c.getMapping().navigationGuidance().contains("F2"),"false unmapped guidance");
    invoke(a,"executeAction",new Class[]{String.class},"unbind-confirm:88:press");
    check(c.getMapping().getShortEntries().get(Keys.MEDIA_PREVIOUS)==DriveAction.SELECT_PREV,"last navigation removal stranded driver");
    put(a,"pendingLearn",new kotlin.Pair<Integer,DriveAction>(Keys.MEDIA_PREVIOUS,DriveAction.TOGGLE_RECORD));
    invoke(a,"executeAction",new Class[]{String.class},"learn-confirm");
    check(c.getMapping().getShortEntries().get(Keys.MEDIA_PREVIOUS)==DriveAction.SELECT_PREV,"destructive Learn stranded driver");
    check(!(boolean)invoke(a,"applyMapping",new Class[]{KeyMapping.class},KeyMapping.Companion.fromStored("ENTER=TOGGLE_RECORD")),"text editor safety gate accepted no navigation");
    check(stored.size()==1&&stored.get("mapping").contains("MEDIA_PREVIOUS=SELECT_PREV"),"unsafe mapping persisted");
    System.out.println("PASS actual Activity mapping transitions: last explicit MENU removal has truthful mapped guidance; last escape removal/Learn/text-save refused before persistence");
  }
  static SpeechHost observedVoice(List<Utterance> starts,List<SpeechDecision> decisions)throws Exception {
    SpeechHost v=voice();
    SpeechArbiter.Output out=(SpeechArbiter.Output)Proxy.newProxyInstance(ReviewBoundaryProbe.class.getClassLoader(),new Class[]{SpeechArbiter.Output.class},(p,m,args)->{
      if(m.getName().equals("play"))starts.add((Utterance)args[0]);
      if(m.getName().equals("decision")){SpeechDecision d=(SpeechDecision)args[0];decisions.add(d);v.decision(d);}return null;});
    put(v,"arbiter",new SpeechArbiter(()->android.os.SystemClock.elapsedRealtime(),out,()->android.os.SystemClock.now));return v;
  }
  static String text(Utterance u){return u.getParts().stream().filter(x->x instanceof SpeechPart.Say).map(x->((SpeechPart.Say)x).getText()).reduce("",String::concat);}
  static MainActivity activity(SpeechHost v,AgentPadHost p)throws Exception {
    MainActivity a=(MainActivity)alloc(MainActivity.class);a.ui=new ArrayList<>();a.permission=-1;
    put(a,"voice",v);put(a,"main",new android.os.Handler());put(a,"timers",new android.os.Handler());put(a,"pad",p);put(a,"microphoneConsent",get(p,"microphoneConsent"));put(a,"showingPad",false);put(a,"hostUx",HostUx.Companion.getPARKED());
    put(a,"session",new DiagnosticSession());put(a,"controls",new DriveControls());put(a,"spokenActions",new SpokenActions());put(a,"tab",PadTab.DIAGNOSTICS);preferences(a,new HashMap<>());
    put(p,"onNativeGrantCue",(kotlin.jvm.functions.Function0<Unit>)()->{try{invoke(a,"offerGrantCue",new Class[]{String.class},DriveSpeech.MIC_GRANTED_RETRY);}catch(Exception e){throw new RuntimeException(e);}return Unit.INSTANCE;});return a;
  }
  static void hondaConsent()throws Exception {
    SpeechHost v=voice();AgentPadHost p=readyPad(v);MainActivity a=activity(v,p);Object b=bridge(p);put(p,"activity",a);
    DriveFeedback feedback=(DriveFeedback)alloc(DriveFeedback.class);feedbackWith(feedback,v,new android.speech.tts.TextToSpeech(),new android.os.Handler());
    check(!(boolean)invoke(a,"hasMicPermission",new Class[]{}),"missing consent treated as granted");check(a.requests==1,"explicit Activity request absent");
    a.onRequestPermissionsResult(4,new String[]{"android.permission.RECORD_AUDIO"},new int[]{-1});
    for(int i=0;i<3;i++)invoke(a,"onResume",new Class[]{});
    MicrophoneConsent consent=(MicrophoneConsent)get(p,"microphoneConsent");check(a.requests==1&&consent.getAsked()&&consent.getDenied(),"denial/resume automatically re-requested");
    invoke(a,"hasMicPermission",new Class[]{});check(a.requests==2,"new explicit permitted retry refused");
    invoke(b,"beginCapture",new Class[]{String.class,String.class},"other:native","Agent");
    put(p,"surface",AgentPadPolicy.SURFACE_WINGMAN);invoke(b,"captureFocus",new Class[]{});
    android.webkit.PermissionRequest web=new android.webkit.PermissionRequest();invoke(p,"requestWebAudio",new Class[]{android.webkit.PermissionRequest.class},web);
    check(a.requests==2&&web.denied&&consent.getPending().getCode()==4,"cross-surface request overlapped Activity dialog");
    a.onRequestPermissionsResult(4,new String[]{"android.permission.RECORD_AUDIO"},new int[]{-1});
    put(a,"hostUx",HostUx.Companion.getUNKNOWN());invoke(a,"hasMicPermission",new Class[]{});invoke(a,"onResume",new Class[]{});check(a.requests==2,"moving NO_SETUP requested consent");
    put(p,"restrictions",HostUx.Companion.getPARKED());
    web=new android.webkit.PermissionRequest();invoke(p,"requestWebAudio",new Class[]{android.webkit.PermissionRequest.class},web);check(a.requests==3,"WebView explicit acquisition not shared");
    invoke(b,"beginCapture",new Class[]{String.class,String.class},"other:native2","Agent");invoke(b,"captureFocus",new Class[]{});check(a.requests==3,"overlapped WebView consent");
    p.onPermissionsResult(2,new int[]{-1});check(web.denied&&!web.granted,"denial spoofed WebView grant");
    android.webkit.PermissionRequest staleWeb=new android.webkit.PermissionRequest();invoke(p,"requestWebAudio",new Class[]{android.webkit.PermissionRequest.class},staleWeb);check(a.requests==4,"old-page permission scenario not requested");
    put(p,"digestPageNonce","new-page");p.onPermissionsResult(2,new int[]{0});check(staleWeb.denied&&!staleWeb.granted&&!p.recordingLive(),"old WebView grant reached new page or implicitly recorded");
    invoke(b,"captureFocus",new Class[]{});check(a.requests==5&&consent.getPending().getCode()==5,"focus explicit retry not shared");
    invoke(b,"cancelFocus",new Class[]{});invoke(b,"beginCapture",new Class[]{String.class,String.class},"other:native3","Agent");check(a.requests==5,"cancelled focus dialog reused by note");
    p.onPermissionsResult(5,new int[]{0});check(!p.recordingLive(),"focus consent became recording or affected another attempt");
    System.out.println("PASS compiled Activity explicit mic -> denial -> three onResume calls: no re-prompt; explicit retry, moving NO_SETUP, shared Activity/native/focus/WebView pending slot and original-owner results");
  }
  static void hondaSpeech()throws Exception {
    List<Utterance> starts=new ArrayList<>();List<SpeechDecision> decisions=new ArrayList<>();SpeechHost v=observedVoice(starts,decisions);AgentPadHost p=readyPad(v);MainActivity a=activity(v,p);
    android.os.SystemClock.now=20000;
    put(a,"resumed",true); // This interaction models a foreground Activity; the strict menu readback is invalid while paused.
    invoke(a,"sayAction",new Class[]{String.class},"Earlier navigation cue");
    invoke(a,"perform",new Class[]{DriveResult.class},new DriveResult(true,DriveAction.MENU,null));
    check(decisions.stream().anyMatch(d->d.getAction().equals("halt")&&d.getReason().equals("navigation_replaced")),"menu did not preempt own prior UI cue");
    android.os.SystemClock.now+=SpeechArbiter.HALT_DRAIN_MS;v.getArbiter().tick();
    check(starts.size()==2&&text(starts.get(1)).equals("Agent Pad. "+AppMenuUi.INSTANCE.instruction(true,false)),
      "actual progressive menu cue never started: count="+starts.size()+" text="+starts.stream().map(ReviewBoundaryProbe::text).toList());
    v.getArbiter().reset();starts.clear();android.os.SystemClock.now+=SpeechArbiter.HALT_DRAIN_MS;
    KeyInspector inspector=(KeyInspector)alloc(KeyInspector.class);KeyLogBuffer buffer=new KeyLogBuffer(200);put(inspector,"buffer",buffer);put(a,"inspector",inspector);
    String raw=KeyLog.INSTANCE.key(123456789,"session","DOWN",88,"KEYCODE_MEDIA_PREVIOUS",0,0,"fixture",0,false,"refused:RECORDING_LOCKED");buffer.add(raw);
    invoke(a,"executeAction",new Class[]{String.class},"recent-keys");String spoken=text(starts.get(0));
    check(spoken.contains("media previous press")&&spoken.contains("refused, recording locked")&&!spoken.contains("scan=")&&!spoken.contains("0x")&&!spoken.contains("1970"),"raw key blobs spoken: "+spoken);check(buffer.recent(1).get(0).equals(raw),"raw key log changed");
    v.getArbiter().reset();starts.clear();android.os.SystemClock.now+=SpeechArbiter.HALT_DRAIN_MS;put(a,"carHost",alloc(CarHost.class));put(a,"hostUx",HostUx.Companion.getUNKNOWN());put(a,"status",new android.widget.TextView());
    String host="Host UX requiresDO=true, mask=511; unrestricted=false";invoke(a,"reportHostStatus",new Class[]{String.class},host);
    check(android.util.Log.lines.contains(host),"exact host log lost");check(starts.size()==1&&text(starts.get(0)).contains("Driving restrictions active")&&!text(starts.get(0)).contains("requiresDO"),"raw host status spoken");
    v.getArbiter().reset();starts.clear();android.os.SystemClock.now+=SpeechArbiter.HALT_DRAIN_MS;put(p,"restrictions",HostUx.Companion.getUNKNOWN());((android.app.Activity)get(p,"activity")).permission=-1;
    DriveControls controls=(DriveControls)get(a,"controls");controls.setActive(true);controls.setNavigating(false);controls.onCommand(Keys.ENTER,30000);check(controls.locked(30010),"probe did not enter pending native lock");
    Object b=bridge(p);invoke(b,"beginCapture",new Class[]{String.class,String.class},"blocked:one","Agent");
    check(scripts(p).stream().anyMatch(x->x.contains("permission_needed")&&!x.contains("permission_needed_announced")),"page falsely marked refusal heard");
    invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("failed","","","permission_needed"));
    check(starts.size()==1&&text(starts.get(0)).equals(MicrophoneAccess.BLOCKED),"blocked press emitted duplicate or no native cue");check(!controls.locked(30010)&&!p.recordingLive(),"blocked failure left native/page input lock");
    v.getArbiter().reset();starts.clear();android.os.SystemClock.now+=SpeechArbiter.HALT_DRAIN_MS;invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("failed","","","permission_denied"));check(starts.size()==1,"other permission denial suppressed");
    v.getArbiter().reset();starts.clear();android.os.SystemClock.now+=SpeechArbiter.HALT_DRAIN_MS;invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("sound","","","native_ready"));check(starts.size()==1&&text(starts.get(0)).contains("Browser audio unlock is not required"),"native sound status never reached arbiter");
    v.getArbiter().reset();starts.clear();android.os.SystemClock.now+=SpeechArbiter.HALT_DRAIN_MS;v.getArbiter().recordingStarted();invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("sound","","","busy"));check(starts.isEmpty(),"status spoken into mic");v.recordingEnded();check(starts.size()==1&&text(starts.get(0)).contains("busy"),"busy status lost instead of queued safely");
    System.out.println("PASS compiled Activity menu preempts only prior UI and starts after drain; recent keys/host status driver summaries retain raw logs; one blocked-mic cue with state release; native sound outcome reaches same arbiter, busy waits for mic close");
  }
  static DriveSettings preferences(MainActivity a,Map<String,String> stored)throws Exception {
    DriveSettings settings=(DriveSettings)alloc(DriveSettings.class);
    Object editor=Proxy.newProxyInstance(ReviewBoundaryProbe.class.getClassLoader(),new Class[]{android.content.SharedPreferences.Editor.class},(p,m,x)->{
      if(m.getName().equals("putString")){stored.put((String)x[0],(String)x[1]);return p;}
      if(m.getName().equals("remove")){stored.remove((String)x[0]);return p;}return null;});
    Object prefs=Proxy.newProxyInstance(ReviewBoundaryProbe.class.getClassLoader(),new Class[]{android.content.SharedPreferences.class},(p,m,x)->{
      if(m.getName().equals("edit"))return editor;
      if(m.getName().equals("getBoolean"))return !x[0].equals("wheel_control");
      if(m.getName().equals("getString"))return stored.getOrDefault((String)x[0],(String)x[1]);return null;});
    put(settings,"prefs",prefs);put(a,"settings",settings);return settings;
  }
  static void roundTwoMappings()throws Exception {
    List<Utterance> heard=new ArrayList<>();SpeechHost v=observedVoice(heard,new ArrayList<>());AgentPadHost p=readyPad(v);MainActivity a=activity(v,p);
    String valid="MEDIA_PREVIOUS=SELECT_PREV;ENTER=TOGGLE_RECORD;ESCAPE=CANCEL;LMEDIA_PREVIOUS=MENU";
    KeyMapping original=KeyMapping.Companion.fromStored(valid);DriveControls c=(DriveControls)get(a,"controls");c.setActive(true);c.setMapping(original);
    Map<String,String> stored=new HashMap<>();stored.put("mapping",original.serialize());DriveSettings settings=preferences(a,stored);
    for(int key:List.of(Keys.ENTER,Keys.MEDIA_PREVIOUS,Keys.ESCAPE)){
      invoke(a,"executeAction",new Class[]{String.class},"unbind-confirm:"+key+":press");
      check(c.getMapping().equals(original)&&stored.get("mapping").equals(original.serialize()),"last Confirm/selection/Cancel removed and persisted: "+key);
    }
    for(var binding:List.of(new kotlin.Pair<>(Keys.ENTER,DriveAction.SELECT_NEXT),new kotlin.Pair<>(Keys.MEDIA_PREVIOUS,DriveAction.CANCEL))){
      put(a,"pendingLearn",binding);invoke(a,"executeAction",new Class[]{String.class},"learn-confirm");
      check(c.getMapping().equals(original)&&stored.get("mapping").equals(original.serialize()),"Learn overwrote final Confirm/selection");
    }
    for(String invalid:List.of("F2=MENU","MEDIA_PREVIOUS=SELECT_PREV;ESCAPE=CANCEL","ENTER=TOGGLE_RECORD;ESCAPE=CANCEL;F2=MENU")){
      KeyMapping bad=KeyMapping.Companion.fromStored(invalid);
      check(!(boolean)invoke(a,"applyMapping",new Class[]{KeyMapping.class},bad),"text-save gate accepted incomplete map");
      try{settings.setMapping(bad);throw new AssertionError("persistence seam accepted incomplete map");}catch(IllegalArgumentException expected){}
      check(stored.get("mapping").equals(original.serialize()),"invalid persisted");
    }
    for(boolean session:List.of(false,true)){
      long t=session?50000:40000;c.onKeyDown(Keys.MEDIA_PREVIOUS,0,t);DriveResult open=c.onKeyDown(Keys.MEDIA_PREVIOUS,1,t+700);c.onKeyUp(Keys.MEDIA_PREVIOUS,t+800);
      invoke(a,"perform",new Class[]{DriveResult.class},open);check(((SpokenActions)get(a,"spokenActions")).getOpen(),"menu entry lost");
      DriveResult confirm=session?c.onCommand(Keys.ENTER,t+1000):c.onKeyDown(Keys.ENTER,0,t+1000);if(!session)c.onKeyUp(Keys.ENTER,t+1010);
      check(confirm.getAction()==DriveAction.TOGGLE_RECORD&&!c.locked(t+1100),"mapped Confirm unavailable or falsely arms");
      DriveResult cancel=c.onCommand(Keys.ESCAPE,t+1500);invoke(a,"perform",new Class[]{DriveResult.class},cancel);check(!((SpokenActions)get(a,"spokenActions")).getOpen(),"mapped Cancel unavailable");
      for(int key:Keys.INSTANCE.getPROTECTED())check(!c.onCommand(key,t+2000).getConsumed(),"reserved swallowed");check(!c.onCommand(300,t+2200).getConsumed(),"unmapped swallowed");
    }
    invoke(a,"executeAction",new Class[]{String.class},"reset");check(((SpokenActions)get(a,"spokenActions")).getOpen(),"reset confirmation submenu not open");
    invoke(a,"executeAction",new Class[]{String.class},"reset-confirm");
    check(c.getMapping().equals(KeyMapping.Companion.getDEFAULT())&&settings.getMapping().equals(KeyMapping.Companion.getDEFAULT()),"reset did not restore operation-complete defaults");
    check(!stored.containsKey("mapping"),"reset persisted a snapshot of today's defaults instead of removing the stored mapping (QR-3)");
    check(!((SpokenActions)get(a,"spokenActions")).getOpen()&&!c.getNavigating(),"reset-confirm left the Diagnostics submenu open (R6)");
    System.out.println("PASS R2-S1 actual Activity remove/Learn/text-save/reset and preferences: retain entry/selection/Confirm/Cancel, prevent overwrites/MENU-only maps, real key/session controls remain operable with reserved/unmapped PASS");
  }
  static MainActivity pauseActivity(SpeechHost v,AgentPadHost p)throws Exception {
    MainActivity a=activity(v,p);put(p,"activity",a);put(a,"showingPad",true);put(a,"tab",PadTab.PAD);put(a,"timers",new android.os.Handler());
    KeyInspector inspector=(KeyInspector)alloc(KeyInspector.class);put(inspector,"buffer",new KeyLogBuffer(200));put(inspector,"main",new android.os.Handler());put(a,"inspector",inspector);
    preferences(a,new HashMap<>());put(a,"lastWheelAt",android.os.SystemClock.now);return a;
  }
  static void roundTwoConsentPause()throws Exception {
    for(int result:List.of(-1,0))for(String ending:List.of("dialog","cancel","replacement","background","result-then-background","finishing")){
      List<Utterance> heard=new ArrayList<>();SpeechHost v=observedVoice(heard,new ArrayList<>());AgentPadHost p=readyPad(v);MainActivity a=pauseActivity(v,p);Object b=bridge(p);String id="r2:"+result+":"+ending;
      invoke(b,"beginCapture",new Class[]{String.class,String.class},id,"Alpha");check(a.requests==1&&a.requestCode==3,"permission not dispatched");
      if(ending.equals("finishing"))a.finishing=true;
      invoke(a,"onPause",new Class[]{}); // FULL actual lifecycle, not just interruptStart/policy
      if(ending.equals("cancel"))invoke(b,"cancelCapture",new Class[]{String.class},id);
      if(ending.equals("replacement"))put(p,"digestPageNonce","replacement-page");
      if(ending.equals("background"))invoke(a,"onStop",new Class[]{});
      int before=scripts(p).size();a.permission=result;
      a.onRequestPermissionsResult(3,new String[]{"android.permission.RECORD_AUDIO"},new int[]{result});
      if(ending.equals("result-then-background"))invoke(a,"onStop",new Class[]{});
      invoke(a,"onResume",new Class[]{});
      var outcomes=scripts(p).stream().filter(x->x.contains("__hnCaptureStarted(")&&x.contains(id)).toList();
      if(ending.equals("dialog")){
        check(outcomes.size()==1&&outcomes.get(0).contains(result==0?"permission_granted_retry":"permission_denied"),"permission pause lost/misrouted original result: "+outcomes);
        invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent(result==0?"ready":"failed","","",result==0?"permission_granted_retry":"permission_denied"));
        check(heard.stream().noneMatch(u->text(u).toLowerCase().contains("retry")),"suppressed context replayed explicit result");
      }else check(outcomes.isEmpty(),"cancelled/replaced/departed page received consent result: "+ending);
      check(!p.recordingLive()&&!((NativeRecorder)get(p,"recorder")).getActive()&&a.requests==1,"resume recorded or re-prompted: "+result+" "+ending);
    }
    for(String phase:List.of("arming","live","unowned-nativePending")){
      SpeechHost v=voice();AgentPadHost p=readyPad(v);MainActivity a=pauseActivity(v,p);Object b=bridge(p);List<kotlin.jvm.functions.Function0<Unit>> go=new ArrayList<>();a.permission=0;p.setBeforeRecord((name,next)->{go.add(next);return true;});
      if(phase.equals("unowned-nativePending")){put(p,"captureAttempt","fake:pending");((PadState)get(p,"state")).requestNative();}
      else{invoke(b,"beginCapture",new Class[]{String.class,String.class},"r2:"+phase,"Alpha");if(phase.equals("live"))go.get(0).invoke();}
      android.media.MediaRecorder hardware=phase.equals("live")?android.media.MediaRecorder.latest:null;
      invoke(a,"onPause",new Class[]{});if(!go.isEmpty())go.get(0).invoke();invoke(a,"onStop",new Class[]{});invoke(a,"onResume",new Class[]{});
      check(!p.recordingLive()&&!((NativeRecorder)get(p,"recorder")).getActive(),"background/arming/pending flag resumed mic: "+phase);
      var results=scripts(p).stream().filter(x->x.contains("__hnCaptureStopped(")).toList();
      if(phase.equals("live")){
        check(results.size()==1&&results.get(0).contains("r2:live")&&results.get(0).contains("Zml4dHVyZS1vZ2c=")&&results.get(0).contains("peak_dbfs"),"live pause lost matching bytes/summary: "+results);
        check(hardware.stopped&&hardware.released,"live handoff did not close resources");
        invoke(a,"onPause",new Class[]{});invoke(a,"onStop",new Class[]{});invoke(a,"onResume",new Class[]{});go.get(0).invoke();
        check(scripts(p).stream().filter(x->x.contains("__hnCaptureStopped(")).count()==1&&!p.recordingLive(),"duplicate/resume redelivered note or reopened mic");
      }else check(results.isEmpty(),"pending/arming discard used Stop & Send");
    }
    {
      SpeechHost v=voice();AgentPadHost p=readyPad(v);MainActivity a=pauseActivity(v,p);Object b=bridge(p);
      ((PadState)get(p,"state")).setMicLive(true);v.recordingStarted();
      invoke(a,"onPause",new Class[]{});
      check(scripts(p).stream().filter(x->x.contains("{action:'stop',via:'pause'}")).count()==1,"page note pause lost Stop handoff");
      check(scripts(p).stream().noneMatch(x->x.contains("action:'cancel'")||x.contains("__hnCaptureStopped(")),"page handoff discarded or fabricated native delivery");
      invoke(b,"micClosed",new Class[]{});invoke(a,"onStop",new Class[]{});invoke(a,"onResume",new Class[]{});
      check(!p.recordingLive(),"page handoff resumed mic");
    }
    System.out.println("PASS R2-S3 FULL compiled Activity pause/result/resume: original dialog grant/deny+retry; cancelled/replaced/background consent ignored; arming/unowned pending discard; live native handoff exact bytes/summary once and closed resources; page Stop retained; no restart/redelivery/re-prompt");
  }

  static void feedbackWith(DriveFeedback f,SpeechHost v,android.speech.tts.TextToSpeech engine,android.os.Handler handler)throws Exception {
    put(f,"main",handler);put(f,"tts",engine);put(f,"ready",true);put(f,"queued",new ArrayList<>());put(f,"callbacks",new HashMap<>());put(f,"strictCallbacks",new HashSet<>());put(f,"unfocused",new HashSet<>());
    put(f,"focus",alloc(android.media.AudioFocusRequest.class));put(f,"audio",new android.media.AudioManager());put(v,"feedback",f);
  }
  /** HOLOC-95 N1: a short heard cue whose end callback is lost (the permission window churn) is never followed by "Readback incomplete". */
  static void shortCueEndLost()throws Exception {
    SpeechHost v=voice();DriveFeedback f=(DriveFeedback)alloc(DriveFeedback.class);
    android.os.Handler handler=new android.os.Handler();android.speech.tts.TextToSpeech engine=new android.speech.tts.TextToSpeech();engine.speaking=false;
    feedbackWith(f,v,engine,handler);
    Utterance u=new Utterance("cue:denied",SpeechKind.CUE,List.of(new SpeechPart.Say(MicrophoneAccess.BLOCKED)),null,0,null,Long.MAX_VALUE,false,0,null,null,false);
    put(v.getArbiter(),"current",u);v.getArbiter().setPrivateAllowed(()->true);android.os.SystemClock.now=1000;
    v.play(u);android.os.SystemClock.now=1000+SpeechTail.SPEECH_CHECK_MS;handler.delayed.get(0).run();
    Utterance now=v.getArbiter().getCurrent();
    check(now!=u,"short cue never ended");
    check(now==null||!text(now).contains("Readback incomplete"),"heard short cue reported as incomplete readback (N1)");
    check(v.getArbiter().getQueued().stream().noneMatch(q->text(q).contains("Readback incomplete")),"incomplete cue queued for a short cue (N1)");
    System.out.println("PASS actual SpeechHost -> DriveFeedback: a short non-private cue whose end callback is lost ends quietly, no false Readback incomplete");
  }
  /** HOLOC-95 F1: a SHORT public readback the driver relies on (host text, bindings) whose end is lost is still reported as incomplete. */
  static void shortPublicReadbackEndLost()throws Exception {
    SpeechHost v=voice();DriveFeedback f=(DriveFeedback)alloc(DriveFeedback.class);
    android.os.Handler handler=new android.os.Handler();android.speech.tts.TextToSpeech engine=new android.speech.tts.TextToSpeech();engine.speaking=false;
    feedbackWith(f,v,engine,handler);
    Utterance u=new Utterance("action:host",SpeechKind.CUE,List.of(new SpeechPart.Say("Installed from the Play Store. Wheel session is held.")),null,0,null,Long.MAX_VALUE,false,0,null,null,false,true);
    put(v.getArbiter(),"current",u);v.getArbiter().setPrivateAllowed(()->true);android.os.SystemClock.now=1000;
    v.play(u);android.os.SystemClock.now=1000+SpeechTail.SPEECH_CHECK_MS;handler.delayed.get(0).run();
    // The engine reads idle with no end reported: the end gets its grace first (F-Q4 idle window), then it is truly lost.
    check(v.getArbiter().getCurrent()==u,"a strict phrase was judged lost the moment the engine read idle (F-Q4 idle window)");
    android.os.SystemClock.now+=SpeechTail.SPEECH_DONE_GRACE_MS;handler.delayed.get(handler.delayed.size()-1).run();
    Utterance now=v.getArbiter().getCurrent();
    boolean said=(now!=null&&text(now).contains("Readback incomplete"))||v.getArbiter().getQueued().stream().anyMatch(q->text(q).contains("Readback incomplete"));
    check(said,"a short public readback whose end was lost was never reported incomplete (F1)");
    System.out.println("PASS actual SpeechHost -> DriveFeedback: a one-part public readback marked as content says Readback incomplete when its end is lost");
  }
  /** HOLOC-95 F-Q8: a private readback native does not take is reported "dropped", and one it keeps waiting is reported "held". */
  static void privateDroppedAndHeld()throws Exception {
    SpeechHost v=voice();PrivateAdmission gate=(PrivateAdmission)get(v,"privateAdmission");
    v.getArbiter().setPrivateAllowed(()->gate.allows(System.currentTimeMillis()));
    List<String> phases=new ArrayList<>();put(v,"onPrivatePhase",(kotlin.jvm.functions.Function2<String,String,Unit>)(id,phase)->{phases.add(id+":"+phase);return Unit.INSTANCE;});
    // 1. The gate is closed at the instant of the call: the page used to hear nothing at all.
    v.privateReadback("p:1","closed gate");
    check(phases.equals(List.of("p:1:dropped")),"a readback dropped at a closed native gate was not reported: "+phases);
    // 2. A private readback waits behind other speech, then the gate closes: it is held, not left unreported (page must not resend).
    v.updatePrivateAdmission(true,true,List.of());phases.clear();
    Utterance other=new Utterance("cue:other",SpeechKind.CUE,List.of(new SpeechPart.Say("Other cue")),null,0,null,Long.MAX_VALUE,false,0,null,null,false);
    put(v.getArbiter(),"current",other);
    v.privateReadback("p:2","queued behind a cue");
    check(phases.isEmpty()&&v.getArbiter().getQueued().stream().anyMatch(q->q.getId().equals("p:2")),"queued private readback was reported or lost: "+phases);
    v.updatePrivateAdmission(true,false,List.of());
    check(phases.equals(List.of("p:2:held")),"a queued private readback held by a closed gate was not reported held: "+phases);
    // 3. A note is being recorded: the non-deferrable readback is dropped by the arbiter and said so.
    v.updatePrivateAdmission(true,true,List.of());phases.clear();
    v.getArbiter().recordingStarted();
    v.privateReadback("p:3","during a note");
    check(phases.equals(List.of("p:3:dropped")),"a readback dropped during a recording was not reported: "+phases);
    // 4. The current page instance that is not trusted-and-visible is told too, instead of waiting forever; a caller holding any
    //    other nonce (a stale or foreign page) is not answered at all, since its ids are only unique within its own page (FQ8-IDCOLLIDE).
    SpeechHost w=voice();AgentPadHost pad=readyPad(w);List<String> padPhases=new ArrayList<>();
    put(w,"onPrivatePhase",(kotlin.jvm.functions.Function2<String,String,Unit>)(id,phase)->{padPhases.add(id+":"+phase);return Unit.INSTANCE;});
    invoke(bridge(pad),"speakPrivateUi",new Class[]{String.class,String.class,String.class},"private:4","stale page","not-the-page-nonce");
    check(padPhases.isEmpty(),"a stale page's readback id was reported to the current page (FQ8-IDCOLLIDE): "+padPhases);
    put(pad,"visible",false);
    invoke(bridge(pad),"speakPrivateUi",new Class[]{String.class,String.class,String.class},"private:5","hidden page",(String)get(pad,"digestPageNonce"));
    check(padPhases.equals(List.of("private:5:dropped")),"the current page's readback was dropped silently while hidden: "+padPhases);
    System.out.println("PASS actual SpeechHost/AgentPadHost: a private readback native does not take is reported dropped (closed gate, recording, untrusted page); a queued one held by a closed gate is reported held");
  }
  /** HOLOC-95 F-Q4 (idle-DONE window): a strict readback whose engine reads idle just before onDone arrives is not reported incomplete. */
  static void idleDoneGrace()throws Exception {
    SpeechHost v=voice();DriveFeedback f=(DriveFeedback)alloc(DriveFeedback.class);
    android.os.Handler handler=new android.os.Handler();android.speech.tts.TextToSpeech engine=new android.speech.tts.TextToSpeech();engine.speaking=false;
    feedbackWith(f,v,engine,handler);
    Utterance u=new Utterance("action:bindings",SpeechKind.CUE,List.of(new SpeechPart.Say("Bindings. Next is media next. Confirm is enter.")),null,0,null,Long.MAX_VALUE,false,0,null,null,false,true);
    put(v.getArbiter(),"current",u);v.getArbiter().setPrivateAllowed(()->true);android.os.SystemClock.now=1000;
    v.play(u);android.os.SystemClock.now=1000+SpeechTail.SPEECH_CHECK_MS;handler.delayed.get(0).run();
    check(v.getArbiter().getCurrent()==u,"strict readback ended at the first idle look, before its end could arrive");
    // The engine's onDone arrives a moment after isSpeaking turned false: the readback was heard whole.
    android.os.SystemClock.now+=300;invoke(f,"finished",new Class[]{String.class,boolean.class},"wheel-1",true);
    check(v.getArbiter().getCurrent()!=u,"the delivered end did not finish the readback");
    for(Runnable r:new ArrayList<>(handler.delayed)){android.os.SystemClock.now+=SpeechTail.SPEECH_DONE_GRACE_MS;r.run();}
    Utterance now=v.getArbiter().getCurrent();
    check(now==null||!text(now).contains("Readback incomplete"),"a readback whose end arrived late was reported incomplete (F-Q4 idle window)");
    check(v.getArbiter().getQueued().stream().noneMatch(q->text(q).contains("Readback incomplete")),"incomplete cue queued for a readback that was heard");
    System.out.println("PASS actual SpeechHost -> DriveFeedback: a strict readback whose engine reads idle before onDone arrives is not falsely incomplete; a truly lost end still is");
  }
  /** HOLOC-95 SR-2 (native half): beginCapture tells the page its attempt is waiting on the system dialog, so the page suspends its start watchdog. */
  static void pendingPermissionSignal()throws Exception {
    SpeechHost v=voice();AgentPadHost p=readyPad(v);MainActivity a=pauseActivity(v,p);Object b=bridge(p);
    invoke(b,"beginCapture",new Class[]{String.class,String.class},"sr2:a","Alpha");
    check(a.requests==1&&a.requestCode==3,"permission not dispatched");
    check(scripts(p).stream().anyMatch(x->x.contains("__hnCapturePermission(")&&x.contains("\"sr2:a\"")&&x.contains(",'pending')")),"native never told the page its attempt waits on the permission dialog (SR-2): "+scripts(p));
    // A legacy start has no attempt id to correlate: it must not emit the signal.
    SpeechHost v2=voice();AgentPadHost p2=readyPad(v2);MainActivity a2=pauseActivity(v2,p2);Object b2=bridge(p2);
    invoke(b2,"startFor",new Class[]{String.class},"old page");
    check(a2.requests==1&&scripts(p2).stream().noneMatch(x->x.contains("__hnCapturePermission(")),"legacy start emitted the correlated pending signal");
    System.out.println("PASS actual AgentPadHost.beginCapture: a correlated attempt sends __hnCapturePermission(attempt,'pending') after the permission request; a legacy start does not");
  }
  /** HOLOC-95 R2Q: a queued private readback that native removes silently on pause is reported cancelled, so the page cannot resend stale text. */
  static void queuedPrivateCancelled()throws Exception {
    for(String how:List.of("clearPrivate","dropFeedback")){
      SpeechHost v=voice();PrivateAdmission gate=(PrivateAdmission)get(v,"privateAdmission");
      v.getArbiter().setPrivateAllowed(()->gate.allows(System.currentTimeMillis()));
      List<String> phases=new ArrayList<>();put(v,"onPrivatePhase",(kotlin.jvm.functions.Function2<String,String,Unit>)(id,phase)->{phases.add(id+":"+phase);return Unit.INSTANCE;});
      v.updatePrivateAdmission(true,true,List.of());
      Utterance other=new Utterance("cue:other",SpeechKind.CUE,List.of(new SpeechPart.Say("Other cue")),null,0,null,Long.MAX_VALUE,false,0,null,null,false);
      put(v.getArbiter(),"current",other);
      v.privateReadback("p:q","queued behind a cue");
      check(phases.isEmpty()&&v.getArbiter().getQueued().stream().anyMatch(q->q.getId().equals("p:q")),"setup: readback not queued: "+phases);
      if(how.equals("clearPrivate"))v.clearPrivate();else v.dropFeedback();
      check(v.getArbiter().getQueued().isEmpty(),how+" left the readback queued");
      check(phases.equals(List.of("p:q:cancelled")),how+" removed a queued private readback without telling the page (R2Q): "+phases);
    }
    System.out.println("PASS actual SpeechHost.clearPrivate / dropFeedback: a queued private readback removed on pause is reported cancelled");
  }
  static long grantCues(SpeechHost v){
    long n=0;Utterance c=v.getArbiter().getCurrent();if(c!=null&&text(c).equals(DriveSpeech.MIC_GRANTED_RETRY))n++;
    for(Utterance q:v.getArbiter().getQueued())if(text(q).equals(DriveSpeech.MIC_GRANTED_RETRY))n++;return n;
  }
  /** HOLOC-95 SR-1: the grant cue is heard once whether the native result or the page event (or both) reports it. */
  static void grantCueOnce()throws Exception {
    List<Utterance> heard=new ArrayList<>();SpeechHost v=observedVoice(heard,new ArrayList<>());AgentPadHost p=readyPad(v);MainActivity a=pauseActivity(v,p);Object b=bridge(p);
    invoke(b,"beginCapture",new Class[]{String.class,String.class},"sr1:a","Alpha");check(a.requests==1,"permission not dispatched");
    invoke(a,"onPause",new Class[]{});a.permission=0;a.onRequestPermissionsResult(3,new String[]{"android.permission.RECORD_AUDIO"},new int[]{0});invoke(a,"onResume",new Class[]{});
    check(grantCues(v)==0,"suppressed explicit grant spoke on resume");
    invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("ready","","","permission_granted_retry"));
    check(grantCues(v)==0,"explicit page follow-up replayed grant");
    // A separate passive stale-permission signal retains its old recovery owner.
    invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("failed","","","permission_needed"));
    check(grantCues(v)==1,"passive grant recovery missing");
    String nativeId=(String)get(a,"permissionGrantCuePending");
    ((kotlin.jvm.functions.Function0<?>)((Map<?,?>)get(v,"heardCallbacks")).get(nativeId)).invoke();
    v.getArbiter().finished(nativeId,"");
    invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("failed","","","permission_needed"));
    check(grantCues(v)==0 && (boolean)get(a,"permissionGrantCueReported"),"completed native cue repeated");
    // The page event alone (no native cue before it) is still said once: the grant stays audible on either route.
    List<Utterance> heard2=new ArrayList<>();SpeechHost v2=observedVoice(heard2,new ArrayList<>());AgentPadHost p2=readyPad(v2);MainActivity a2=pauseActivity(v2,p2);a2.permission=0;
    invoke(a2,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("failed","","","permission_needed"));
    check(grantCues(v2)==1,"page-only grant cue lost: "+grantCues(v2));
    System.out.println("PASS compiled Activity grant: native + page event share one pending grant cue");
  }
  static void permissionEventTruth()throws Exception {
    for(boolean nativeCue:List.of(false,true)) {
      List<Utterance> starts=new ArrayList<>();SpeechHost v=observedVoice(starts,new ArrayList<>());AgentPadHost p=readyPad(v);MainActivity a=pauseActivity(v,p);
      DriveControls c=(DriveControls)get(a,"controls");c.setActive(true);c.setNavigating(false);a.permission=0;
      if(nativeCue)invoke(a,"offerGrantCue",new Class[]{String.class},DriveSpeech.MIC_GRANTED_RETRY);
      c.onCommand(Keys.ENTER,android.os.SystemClock.now);check(c.locked(android.os.SystemClock.now+1),"test did not arm lock");
      int reads=a.permissionReads;invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("failed","","","permission_granted_retry"));
      invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("failed","","","permission_needed"));
      check(a.permissionReads>=reads+2,"permission failures skipped OS grant reread");
      check(!c.locked(android.os.SystemClock.now+1),"suppression retained recording lock");
      check(grantCues(v)==1,"grant cue missing or repeated native="+nativeCue);
      check(starts.stream().noneMatch(u->text(u).contains("not granted")||text(u).contains("access is off")),"stale denial spoken after grant");
      check(a.requests==0&&!p.recordingLive(),"stale page event requested or recorded");
      v.getArbiter().reset();put(a,"permissionGrantCuePending",null);android.os.SystemClock.now+=1000;starts.clear();a.permission=-1;
      invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("failed","","","permission_needed"));
      check(starts.stream().anyMatch(u->text(u).equals(MicrophoneAccess.BLOCKED)),"revoked grant did not refuse");
      v.getArbiter().reset();android.os.SystemClock.now+=1000;starts.clear();
      invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("ready","","","permission_granted_retry"));
      check(starts.stream().noneMatch(u->text(u).equals(DriveSpeech.MIC_GRANTED_RETRY)),"revoked grant got stale ready cue");
      v.getArbiter().reset();android.os.SystemClock.now+=1000;starts.clear();a.permission=0;
      invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("failed","","","permission_needed"));
      check(grantCues(v)==1,"regrant after observed revoke did not produce truthful cue");
    }
    System.out.println("PASS actual Activity onPadEvent: grant rechecked, native/page ownership deduped, stale failures truthful, revoke and lock preserved");
  }
  static void grantCueRecovery()throws Exception {
    for(String failure:List.of("reset","focus","error","expiry","recording")) {
      android.os.SystemClock.now=200000;
      List<Utterance> starts=new ArrayList<>();List<SpeechDecision> decisions=new ArrayList<>();SpeechHost v=observedVoice(starts,decisions);
      AgentPadHost p=readyPad(v);MainActivity a=pauseActivity(v,p);a.permission=0;
      v.setOnArbiterDecision(d->{try{invoke(a,"onMicrophoneSpeechDecision",new Class[]{SpeechDecision.class},d);}catch(Exception e){throw new RuntimeException(e);}return Unit.INSTANCE;});
      SpeechArbiter arb=v.getArbiter();
      PadEvent ev=new PadEvent("failed","","","permission_needed");
      if(failure.equals("expiry"))arb.offer(new Utterance("long-grant-reply",SpeechKind.REPLY,List.of(new SpeechPart.Say("reply"))));
      invoke(a,"onPadEvent",new Class[]{PadEvent.class},ev);String id=(String)get(a,"permissionGrantCuePending");
      check(id!=null && grantCues(v)==1 && !(boolean)get(a,"permissionGrantCueReported"),"cue not pending "+failure);
      kotlin.jvm.functions.Function0<?> stale=(kotlin.jvm.functions.Function0<?>)((Map<?,?>)get(v,"heardCallbacks")).get(id);
      invoke(a,"onPadEvent",new Class[]{PadEvent.class},ev);check(grantCues(v)==1,"concurrent cue repeated");
      if(failure.equals("reset"))arb.reset();
      if(failure.equals("focus"))arb.focusLost(id,"focus_lost",false);
      if(failure.equals("error"))arb.finished(id,"error:focus_denied");
      if(failure.equals("recording")){arb.recordingStarted();arb.recordingEnded();}
      if(failure.equals("expiry")){android.os.SystemClock.now+=40000;arb.finished("long-grant-reply","");}
      check(get(a,"permissionGrantCuePending")==null && !(boolean)get(a,"permissionGrantCueReported"),"failure left cue owned "+failure);
      check((long)get(a,"permissionGrantCuePendingAt")==0&&!((Map<?,?>)get(v,"heardCallbacks")).containsKey(id),"real SpeechHost decision did not clear failed callback/timestamp "+failure);
      int before=starts.size();android.os.SystemClock.now+=1000;put(a,"lastWheelAt",android.os.SystemClock.now);stale.invoke();
      check(!(boolean)get(a,"permissionGrantCueReported") && starts.size()==before,"stale callback marked delivered or self-retried");
      invoke(a,"onPadEvent",new Class[]{PadEvent.class},ev);
      String retry=(String)get(a,"permissionGrantCuePending");check(retry!=null&&!retry.equals(id)&&grantCues(v)==1,"explicit retry missing "+failure+" old="+id+" retry="+retry+" count="+grantCues(v)+" decisions="+decisions);
      ((kotlin.jvm.functions.Function0<?>)((Map<?,?>)get(v,"heardCallbacks")).get(retry)).invoke();
      check((boolean)get(a,"permissionGrantCueReported"),"completed retry not marked delivered");
      arb.finished(retry,"");invoke(a,"onPadEvent",new Class[]{PadEvent.class},ev);check(grantCues(v)==0,"completed cue repeated");
      check(starts.stream().noneMatch(u->text(u).contains("not granted")||text(u).contains("access is off")),"false denial during granted epoch");
      check(a.requests==0&&!p.recordingLive(),"cue recovery requested or recorded");
      a.permission=-1;invoke(a,"microphoneGranted",new Class[]{});a.permission=0;invoke(a,"onPadEvent",new Class[]{PadEvent.class},ev);
      check(grantCues(v)==1 && !(boolean)get(a,"permissionGrantCueReported"),"regrant did not open new epoch");
      stale.invoke();check(!(boolean)get(a,"permissionGrantCueReported"),"old epoch completed new cue");
    }
    System.out.println("PASS actual Activity/SpeechHost/arbiter grant cue reset, focus, error, expiry, recording: later explicit retry, completion dedupe, stale callback and revoke/regrant");
  }
  /** Constructor-owned arbiter and output; only Android framework edges are fixtures. */
  static final class RealGrantFixture {
    final android.content.Context context=new android.content.Context();
    final SpeechHost voice=new SpeechHost(context);
    final AgentPadHost pad;
    final MainActivity activity;
    final List<SpeechDecision> decisions=new ArrayList<>();
    final android.speech.tts.TextToSpeech tts;
    RealGrantFixture()throws Exception {
      pad=readyPad(voice); activity=pauseActivity(voice,pad); activity.permission=0;
      put(activity,"resumed",true); ((android.os.Handler)get(activity,"main")).queued=true;
      voice.setOnArbiterDecision(d->{decisions.add(d);try{invoke(activity,"onMicrophoneSpeechDecision",new Class[]{SpeechDecision.class},d);}catch(Exception e){throw new RuntimeException(e);}return Unit.INSTANCE;});
      voice.getFeedback().prepare(); tts=android.speech.tts.TextToSpeech.latest; tts.initialized();
    }
    String offer()throws Exception {grantEvent(activity);String pending=(String)get(activity,"permissionGrantCuePending");if(pending!=null)return pending;return decisions.stream().filter(d->d.getId().startsWith("permission-grant:")&&d.getAction().equals("queued")).findFirst().orElseThrow(()->new AssertionError("grant offer missing: "+decisions)).getId();}
    void terminal(String id,String action,String reason)throws Exception {
      check(decisions.stream().anyMatch(d->d.getId().equals(id)&&d.getAction().equals(action)&&d.getReason().equals(reason)),"Activity observer missed "+action+"/"+reason+" for "+id+": "+decisions);
      check(get(activity,"permissionGrantCuePending")==null&&(long)get(activity,"permissionGrantCuePendingAt")==0&&!(boolean)get(activity,"permissionGrantCueReported"),"Activity retained failed grant "+action+"/"+reason);
      check(!((Map<?,?>)get(voice,"heardCallbacks")).containsKey(id),"host retained terminal callback");
    }
  }
  /** Observe actual constructor wiring for every terminal class, including playback focus refusal. */
  static void realGrantBoundaries()throws Exception {
    for(String scenario:List.of("reset-halt","reset-drop","expiry","focus-denied")) {
      android.os.SystemClock.now=700000;
      RealGrantFixture f=new RealGrantFixture();SpeechArbiter arb=f.voice.getArbiter();
      // The real host correctly refuses a synthetic REPLY made of Say parts: REPLY is leased clip-only.
      // A real held TTS cue keeps the constructor-owned output busy for reset/expiry coverage;
      // separate long-reply probes below exercise reply identity and its preservation.
      Utterance reply=new Utterance("real-long-output",SpeechKind.CUE,List.of(new SpeechPart.Say("Long output")));
      if(scenario.equals("reset-drop")||scenario.equals("expiry"))arb.offer(reply);
      if(scenario.equals("focus-denied"))f.context.fixtureAudio.requestResult=0;
      String id=f.offer();
      if(scenario.equals("reset-halt")){check(arb.getCurrent()!=null&&arb.getCurrent().getId().equals(id),"grant did not start");f.voice.reset();f.terminal(id,"halt","reset");}
      if(scenario.equals("reset-drop")){check(arb.getCurrent()==reply&&arb.getQueued().stream().anyMatch(u->u.getId().equals(id)),"grant not queued behind reply: current="+arb.getCurrent()+" queued="+arb.getQueued()+" decisions="+f.decisions);f.voice.reset();f.terminal(id,"drop","reset");}
      if(scenario.equals("expiry")){check(arb.getCurrent()==reply,"reply not playing");android.os.SystemClock.now+=SpeechArbiter.CUE_WAIT_MS+1;arb.finished(reply.getId(),"");f.terminal(id,"drop","expired");}
      if(scenario.equals("focus-denied")){check(f.context.fixtureAudio.requests>=1&&f.tts.spoken.isEmpty(),"real focus request not denied: requests="+f.context.fixtureAudio.requests+" spoken="+f.tts.spoken);f.terminal(id,"end","error:readback_incomplete");}
      check(f.activity.requests==0&&!f.pad.recordingLive(),"probe requested permission or opened mic");
      System.out.println("PASS HOLOC-116 real constructor arbiter/output -> SpeechHost -> Activity observer: "+scenario);
    }
  }
  static void observeGrantDecisions(SpeechHost v,MainActivity a)throws Exception {
    put(a,"resumed",true);
    ((android.os.Handler)get(a,"main")).queued=true;
    v.setOnArbiterDecision(d->{try{invoke(a,"onMicrophoneSpeechDecision",new Class[]{SpeechDecision.class},d);}catch(Exception e){throw new RuntimeException(e);}return Unit.INSTANCE;});
  }
  static void grantEvent(MainActivity a)throws Exception {
    put(a,"lastWheelAt",android.os.SystemClock.now);
    invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("failed","","","permission_needed"));
  }
  static void completeGrant(SpeechHost v)throws Exception {
    Utterance u=v.getArbiter().getCurrent();check(u!=null&&u.getId().startsWith("permission-grant:"),"no active grant to complete");
    DriveFeedback f=(DriveFeedback)alloc(DriveFeedback.class);
    feedbackWith(f,v,new android.speech.tts.TextToSpeech(),new android.os.Handler());
    v.play(u);invoke(f,"finished",new Class[]{String.class,boolean.class},"wheel-1",true);
    check(v.getArbiter().getCurrent()==null,"SpeechHost completion did not end grant");
  }
  /** HOLOC-114: reset must remove the actual host's heard callback and leave retry to another eligible event. */
  static void grantCueHostReset()throws Exception {
    android.os.SystemClock.now=300000;
    List<Utterance> starts=new ArrayList<>();List<SpeechDecision> ds=new ArrayList<>();
    SpeechHost v=observedVoice(starts,ds);AgentPadHost p=readyPad(v);MainActivity a=pauseActivity(v,p);a.permission=0;
    observeGrantDecisions(v,a);grantEvent(a);String old=(String)get(a,"permissionGrantCuePending");
    kotlin.jvm.functions.Function0<?> stale=(kotlin.jvm.functions.Function0<?>)((Map<?,?>)get(v,"heardCallbacks")).get(old);
    v.reset();((android.os.Handler)get(a,"main")).drain();
    check(ds.stream().anyMatch(d->d.getId().equals(old)&&d.getAction().equals("halt")&&d.getReason().equals("reset")),"host reset did not forward terminal decision");
    check(get(a,"permissionGrantCuePending")==null&&(long)get(a,"permissionGrantCuePendingAt")==0&&!(boolean)get(a,"permissionGrantCueReported"),"host reset left grant owned");
    check(!((Map<?,?>)get(v,"heardCallbacks")).containsKey(old)&&starts.size()==1&&grantCues(v)==0,"host reset kept callback or self-retried");
    android.os.SystemClock.now+=SpeechArbiter.HALT_DRAIN_MS+1;grantEvent(a);
    String fresh=(String)get(a,"permissionGrantCuePending");check(fresh!=null&&!fresh.equals(old),"host reset blocked later eligible cue");
    stale.invoke();v.decision(new SpeechDecision("halt",old,"cue",null,0,"reset",android.os.SystemClock.now,"idle"));
    check(fresh.equals(get(a,"permissionGrantCuePending"))&&!(boolean)get(a,"permissionGrantCueReported"),"old reset/completion cleared fresh cue");
    completeGrant(v);grantEvent(a);
    check((boolean)get(a,"permissionGrantCueReported")&&grantCues(v)==0&&a.requests==0&&!p.recordingLive(),"reset recovery not heard-once or changed consent/capture");
    System.out.println("PASS HOLOC-114 actual SpeechHost.reset -> decision cleanup: callback/timestamp cleared, no automatic retry, later eligible cue and stale reset/completion isolation");
  }
  /** HOLOC-114: a live reply must not strand an expired pending grant, nor be interrupted by its replacement. */
  static void grantCueLongReplyExpiry()throws Exception {
    android.os.SystemClock.now=400000;
    List<Utterance> starts=new ArrayList<>();List<SpeechDecision> ds=new ArrayList<>();
    SpeechHost v=observedVoice(starts,ds);AgentPadHost p=readyPad(v);MainActivity a=pauseActivity(v,p);a.permission=0;
    observeGrantDecisions(v,a);
    SpeechArbiter arb=v.getArbiter();Utterance reply=new Utterance("holoc114-long-reply",SpeechKind.REPLY,List.of(new SpeechPart.Say("Long reply")));
    arb.offer(reply);invoke(a,"offerGrantCue",new Class[]{String.class},DriveSpeech.MIC_GRANTED_RETRY);String old=(String)get(a,"permissionGrantCuePending");
    long offered=(long)get(a,"permissionGrantCuePendingAt");
    kotlin.jvm.functions.Function0<?> stale=(kotlin.jvm.functions.Function0<?>)((Map<?,?>)get(v,"heardCallbacks")).get(old);
    check(offered==android.os.SystemClock.now,"pending timestamp not monotonic offer time");
    android.os.SystemClock.now+=SpeechArbiter.CUE_WAIT_MS;put(a,"lastWheelAt",android.os.SystemClock.now);
    invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("ready","","","permission_granted_retry"));
    check(old.equals(get(a,"permissionGrantCuePending"))&&(long)get(a,"permissionGrantCuePendingAt")==offered&&grantCues(v)==1,"unexpired grant was replaced or timestamp refreshed");
    android.os.SystemClock.now++;arb.tick();
    check(old.equals(get(a,"permissionGrantCuePending"))&&arb.getCurrent()==reply,"fixture did not retain expired pending behind live reply");
    grantEvent(a);String fresh=(String)get(a,"permissionGrantCuePending");
    check(fresh!=null&&!old.equals(fresh)&&grantCues(v)==1,"expired pending blocked eligible event behind long reply");
    check(arb.getCurrent()==reply&&starts.equals(List.of(reply)),"expiry disrupted active reply");
    check(ds.stream().anyMatch(d->d.getId().equals(old)&&d.getAction().equals("drop")&&d.getReason().equals("grant_expired")),"old cue was not cancelled through real SpeechHost decision");
    check(!((Map<?,?>)get(v,"heardCallbacks")).containsKey(old),"SpeechHost retained cancelled callback");
    check((long)get(a,"permissionGrantCuePendingAt")==android.os.SystemClock.now,"fresh grant kept old timestamp");
    for(String action:List.of("drop","halt","end")) {
      v.decision(new SpeechDecision(action,old,"cue",null,0,"error:late",android.os.SystemClock.now+1,"idle"));
      // Inject a reordered notification at the Activity consumer boundary without fabricating a host playback end.
      invoke(a,"onMicrophoneSpeechDecision",new Class[]{SpeechDecision.class},new SpeechDecision(action,fresh,"cue",null,0,"error:reordered",offered,"idle"));
      check(fresh.equals(get(a,"permissionGrantCuePending")),"stale/reordered "+action+" cleared newer pending");
    }
    stale.invoke();check(fresh.equals(get(a,"permissionGrantCuePending"))&&!(boolean)get(a,"permissionGrantCueReported"),"stale completion stole fresh pending");
    grantEvent(a);check(grantCues(v)==1&&starts.size()==1,"fresh pending did not dedupe");
    arb.finished(reply.getId(),"");check(arb.getCurrent()!=null&&arb.getCurrent().getId().equals(fresh),"fresh grant did not start after reply");
    android.os.SystemClock.now+=SpeechArbiter.CUE_WAIT_MS+1;grantEvent(a);
    check(arb.getCurrent().getId().equals(fresh)&&fresh.equals(get(a,"permissionGrantCuePending")),"wait deadline cut already-active grant speech");
    completeGrant(v);grantEvent(a);
    check((boolean)get(a,"permissionGrantCueReported")&&get(a,"permissionGrantCuePending")==null&&(long)get(a,"permissionGrantCuePendingAt")==0&&grantCues(v)==0,"heard grant did not dedupe/clear timestamp");
    check(ds.stream().noneMatch(d->d.getId().equals(reply.getId())&&d.getAction().equals("halt"))&&a.requests==0&&!p.recordingLive(),"grant recovery halted reply, requested permission or opened mic");
    System.out.println("PASS HOLOC-114 long reply: exact-deadline dedupe, expired pending cancellation via SpeechHost, fresh eligible cue, stale/reordered decisions, active reply/grant untouched, real heard completion");
  }
  /** Distinct clock reads must not expire a grant before the arbiter's own admission deadline. */
  static void grantCueAdmissionClock()throws Exception {
    android.os.SystemClock.now=500000;
    List<Utterance> starts=new ArrayList<>();List<SpeechDecision> ds=new ArrayList<>();
    SpeechHost v=observedVoice(starts,ds);AgentPadHost p=readyPad(v);MainActivity a=pauseActivity(v,p);a.permission=0;
    observeGrantDecisions(v,a);SpeechArbiter arb=v.getArbiter();
    Utterance reply=new Utterance("clock-reply",SpeechKind.REPLY,List.of(new SpeechPart.Say("reply")));arb.offer(reply);
    put(a,"lastWheelAt",android.os.SystemClock.now);
    android.os.SystemClock.advance=true;
    try { invoke(a,"offerGrantCue",new Class[]{String.class},DriveSpeech.MIC_GRANTED_RETRY); }
    finally { android.os.SystemClock.advance=false; }
    String old=(String)get(a,"permissionGrantCuePending");long offered=(long)get(a,"permissionGrantCuePendingAt");
    SpeechDecision queued=ds.stream().filter(d->d.getId().equals(old)&&d.getAction().equals("queued")).findFirst().orElseThrow();
    // Under this deterministic clock, queue insertion is the read immediately before the queued decision.
    long admitted=queued.getAt()-1;
    check(admitted>offered,"fixture did not advance between Activity offer and arbiter admission");
    android.os.SystemClock.now=admitted+SpeechArbiter.CUE_WAIT_MS;grantEvent(a);
    check(old.equals(get(a,"permissionGrantCuePending"))&&grantCues(v)==1&&!arb.queuedWaitExpired(old),"grant replaced at exact arbiter deadline");
    check(ds.stream().noneMatch(d->d.getId().equals(old)&&d.getReason().equals("grant_expired")),"unexpired grant cancelled");
    android.os.SystemClock.now++;grantEvent(a);String fresh=(String)get(a,"permissionGrantCuePending");
    check(fresh!=null&&!fresh.equals(old)&&grantCues(v)==1,"expired grant not replaced after arbiter deadline");
    check(arb.getCurrent()==reply&&starts.equals(List.of(reply))&&ds.stream().noneMatch(d->d.getId().equals(reply.getId())&&d.getAction().equals("halt")),"clock recovery disrupted reply");
    check(ds.stream().anyMatch(d->d.getId().equals(old)&&d.getReason().equals("grant_expired")),"expired grant lacked host cancellation decision");
    System.out.println("PASS HOLOC-114 distinct offer/admission clock: exact queue deadline dedupes; next tick replaces without halting reply");
  }
  /** HOLOC-114: actual focus request refusal traverses DriveFeedback -> SpeechHost -> Activity, not a fabricated end. */
  static void grantCueDeniedFocus()throws Exception {
    android.os.SystemClock.now=600000;
    List<Utterance> starts=new ArrayList<>();List<SpeechDecision> ds=new ArrayList<>();
    SpeechHost v=observedVoice(starts,ds);AgentPadHost p=readyPad(v);MainActivity a=pauseActivity(v,p);a.permission=0;
    observeGrantDecisions(v,a);
    DriveFeedback f=(DriveFeedback)alloc(DriveFeedback.class);android.speech.tts.TextToSpeech engine=new android.speech.tts.TextToSpeech();
    feedbackWith(f,v,engine,new android.os.Handler());put(f,"focus",null);
    android.media.AudioManager audio=(android.media.AudioManager)get(f,"audio");audio.requestResult=0;
    grantEvent(a);String old=(String)get(a,"permissionGrantCuePending");
    kotlin.jvm.functions.Function0<?> stale=(kotlin.jvm.functions.Function0<?>)((Map<?,?>)get(v,"heardCallbacks")).get(old);
    v.play(v.getArbiter().getCurrent());
    check(audio.requests==1&&engine.spoken.isEmpty(),"probe did not deny actual focus request");
    check(ds.stream().anyMatch(d->d.getId().equals(old)&&d.getAction().equals("end")&&!d.getReason().isEmpty()),"failed playback did not traverse real SpeechHost decision");
    check(get(a,"permissionGrantCuePending")==null&&(long)get(a,"permissionGrantCuePendingAt")==0&&!(boolean)get(a,"permissionGrantCueReported"),"denied focus kept pending/delivered state");
    check(!((Map<?,?>)get(v,"heardCallbacks")).containsKey(old),"SpeechHost kept denied-focus callback");
    // The existing incomplete-readback cue is not a grant retry and its policy is outside HOLOC-114.
    Utterance incomplete=v.getArbiter().getCurrent();if(incomplete!=null)v.getArbiter().finished(incomplete.getId(),"");
    ((android.os.Handler)get(a,"main")).drain();
    check(grantCues(v)==0,"denied focus self-retried grant");
    android.os.SystemClock.now++;grantEvent(a);String fresh=(String)get(a,"permissionGrantCuePending");
    check(fresh!=null&&!fresh.equals(old),"later event could not recover denied focus");
    stale.invoke();check(!(boolean)get(a,"permissionGrantCueReported")&&fresh.equals(get(a,"permissionGrantCuePending")),"denied-focus stale completion claimed retry");
    completeGrant(v);grantEvent(a);check(grantCues(v)==0&&(boolean)get(a,"permissionGrantCueReported"),"recovered cue failed heard-once semantics");
    check(a.requests==0&&!p.recordingLive(),"focus probe requested consent or recorded");
    System.out.println("PASS HOLOC-114 actual denied focus: DriveFeedback -> SpeechHost decision -> Activity cleanup, no automatic grant retry, later eligible recovery and heard-once");
  }
  /** HOLOC-95 QR-5: only the live WebView's page start ends the live attempt. */
  static void pageStartedGuard()throws Exception {
    SpeechHost v=voice();AgentPadHost p=readyPad(v);MainActivity a=pauseActivity(v,p);Object b=bridge(p);a.permission=0;
    invoke(b,"beginCapture",new Class[]{String.class,String.class},"qr5:a","Alpha");
    check("qr5:a".equals(get(p,"captureAttempt")),"attempt not owned");
    invoke(p,"pageStarted",new Class[]{android.webkit.WebView.class},new android.webkit.WebView());
    check("qr5:a".equals(get(p,"captureAttempt")),"a stale or foreign WebView's page start cancelled the live attempt (QR-5)");
    invoke(p,"pageStarted",new Class[]{android.webkit.WebView.class},(android.webkit.WebView)get(p,"web"));
    check(get(p,"captureAttempt")==null,"the live WebView's page start did not end its attempt");
    System.out.println("PASS actual AgentPadHost.pageStarted: only the live WebView ends the live attempt");
  }
  /** HOLOC-95 SR-3: an already-incomplete stored mapping loads as the defaults and is dropped from storage. */
  static void incompleteStoredMapping()throws Exception {
    MainActivity a=(MainActivity)alloc(MainActivity.class);Map<String,String> stored=new HashMap<>();
    DriveSettings settings=preferences(a,stored);
    stored.put("mapping","MEDIA_NEXT=SELECT_NEXT;ENTER=TOGGLE_RECORD");
    KeyMapping.Companion.Loaded loaded=settings.loadMapping();
    check(loaded.getRepaired()&&loaded.getMapping().equals(KeyMapping.Companion.getDEFAULT()),"incomplete stored mapping loaded unvalidated (SR-3)");
    check(!stored.containsKey("mapping"),"incomplete mapping left in storage");
    stored.put("mapping",KeyMapping.Companion.getDEFAULT().bind(Keys.F7,DriveAction.TOGGLE_RECORD,false).serialize());
    KeyMapping.Companion.Loaded fine=settings.loadMapping();
    check(!fine.getRepaired()&&stored.containsKey("mapping"),"a complete custom mapping was repaired");
    System.out.println("PASS actual DriveSettings.loadMapping: incomplete stored mapping repaired to defaults and dropped; complete custom mapping kept");
  }
  /** HOLOC-95 F-Q5: Cancel on an idle Wingman tab goes back to the radio; an open page menu, or an old page that never reports, keeps it ours. */
  static void wingmanIdleCancel()throws Exception {
    SpeechHost v=voice();AgentPadHost p=readyPad(v);MainActivity a=activity(v,p);preferences(a,new HashMap<>());put(a,"tab",PadTab.WINGMAN);put(a,"showingPad",true);
    DriveControls c=(DriveControls)get(a,"controls");
    invoke(a,"recomputeNavigation",new Class[]{});check(c.getNavigating()&&!c.getCancelIdle(),"a page that never reports must keep Cancel (older pad build)");
    invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("menu_state","","","closed"));
    check(c.getNavigating()&&c.getCancelIdle(),"idle Wingman did not hand Cancel back");
    c.setActive(true);check(!c.onCommand(Keys.MEDIA_STOP,60000).getConsumed(),"idle Wingman swallowed the radio's Stop");
    invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("menu_state","","","open"));
    check(c.getNavigating()&&!c.getCancelIdle(),"an open Wingman menu lost Cancel");c.setActive(true);
    check(c.onCommand(Keys.MEDIA_STOP,61000).getAction()==DriveAction.CANCEL,"open Wingman menu no longer cancels");
    System.out.println("PASS compiled Activity Wingman: idle Cancel returns to the radio, open menu keeps Cancel, a page that never reports keeps the old routing");
  }
  /** HOLOC-95 F-Q3: the page is told whether the host spoke the capture state, so only one owner says it. */
  static void focusStateOwner()throws Exception {
    List<Utterance> heard=new ArrayList<>();SpeechHost v=observedVoice(heard,new ArrayList<>());AgentPadHost p=readyPad(v);
    invoke(p,"focusCaptureState",new Class[]{String.class},"Focus saved.");
    check(scripts(p).stream().anyMatch(x->x.contains("__hnFocusCaptureState(")&&x.endsWith(",true)")),"page not told the host spoke: "+scripts(p));
    check(heard.size()+v.getArbiter().getQueued().size()>=1,"host did not speak the capture state");
    put(p,"visible",false);
    invoke(p,"focusCaptureState",new Class[]{String.class},"Focus hidden.");
    check(scripts(p).stream().anyMatch(x->x.contains("Focus hidden.")&&x.endsWith(",false)")),"page not left to speak when the host stayed silent");
    System.out.println("PASS actual AgentPadHost.focusCaptureState: the page is told whether the host spoke, one owner says each capture state");
  }

  /** HOLOC-95 F-Q7: a held Cancel with nothing open says so; spoken key inspection names a key once, not on every auto-repeat. */
  static void idleCancelAndInspection()throws Exception {
    List<Utterance> heard=new ArrayList<>();SpeechHost v=observedVoice(heard,new ArrayList<>());AgentPadHost p=readyPad(v);MainActivity a=activity(v,p);
    preferences(a,new HashMap<>());put(a,"carHost",alloc(CarHost.class));put(a,"hostUx",HostUx.Companion.getUNKNOWN());
    android.os.SystemClock.now=90000;
    invoke(a,"perform",new Class[]{DriveResult.class},new DriveResult(true,null,Refusal.NOT_RECORDING));
    check(heard.size()==1&&text(heard.get(0)).equals("Nothing to cancel."),"held Cancel with nothing open was silent: "+heard.size());
    v.getArbiter().reset();heard.clear();android.os.SystemClock.now+=SpeechArbiter.HALT_DRAIN_MS;
    put(a,"inspectingKeys",true);
    invoke(a,"inspectKey",new Class[]{int.class,int.class,String.class,int.class},Keys.MEDIA_NEXT,android.view.KeyEvent.ACTION_DOWN,"activity",0);
    check(heard.size()==1&&text(heard.get(0)).contains("MEDIA_NEXT"),"first press of an inspected key not spoken: "+heard.size());
    v.getArbiter().reset();heard.clear();android.os.SystemClock.now+=SpeechArbiter.HALT_DRAIN_MS;
    for(int repeat=1;repeat<=5;repeat++)invoke(a,"inspectKey",new Class[]{int.class,int.class,String.class,int.class},Keys.MEDIA_NEXT,android.view.KeyEvent.ACTION_DOWN,"activity",repeat);
    check(heard.isEmpty()&&v.getArbiter().getQueued().isEmpty(),"key auto-repeats were each read out (F-Q7)");
    System.out.println("PASS compiled Activity: held Cancel with nothing open says so once; key inspection reads a press once, not its auto-repeats");
  }


  /** HOLOC-95 round 4: the parked Reset button removes the stored mapping like the spoken route (QR3-PARKED); the key inspector is a navigation flow (NIT-INSPECT-NAV). */
  static void parkedResetAndInspector()throws Exception {
    SpeechHost v=voice();AgentPadHost p=readyPad(v);MainActivity a=activity(v,p);
    DriveControls c=(DriveControls)get(a,"controls");c.setActive(true);
    Map<String,String> stored=new HashMap<>();KeyMapping custom=KeyMapping.Companion.getDEFAULT().bind(Keys.F7,DriveAction.SELECT_NEXT,false);
    stored.put("mapping",custom.serialize());DriveSettings settings=preferences(a,stored);c.setMapping(custom);
    check(invoke(a,"resetMappingFromScreen",new Class[]{}).equals("Mapping reset"),"parked reset did not report");
    check(c.getMapping().equals(KeyMapping.Companion.getDEFAULT())&&settings.getMapping().equals(KeyMapping.Companion.getDEFAULT()),"parked reset did not restore the defaults");
    check(!stored.containsKey("mapping"),"the parked Reset button persisted a snapshot of today's defaults instead of removing the stored mapping (QR3-PARKED)");
    // The key inspector is a flow Cancel leaves: on the Pad tab (not navigating otherwise) a mapped Cancel must reach it, not the radio.
    put(a,"tab",PadTab.PAD);invoke(a,"recomputeNavigation",new Class[]{});
    check(!c.getNavigating()&&!c.onCommand(Keys.MEDIA_STOP,70000).getConsumed(),"idle Pad did not hand the radio's Stop back");
    put(a,"inspectingKeys",true);invoke(a,"recomputeNavigation",new Class[]{});
    check(c.getNavigating()&&c.onCommand(Keys.MEDIA_STOP,71000).getAction()==DriveAction.CANCEL,"Cancel could not leave the key inspector (NIT-INSPECT-NAV)");
    // R4-INSPECT-RATIONALE: with the spoken menu closed, a mapped Cancel really leaves the inspector (it promises "Cancel leaves"), and does not reach the page.
    put(a,"showingPad",true);int scriptsBefore=scripts(readyPadOf(a)).size();
    invoke(a,"perform",new Class[]{DriveResult.class},c.onCommand(Keys.MEDIA_STOP,72000));
    check(!(boolean)get(a,"inspectingKeys"),"Cancel did not leave the key inspector with the menu closed (R4-INSPECT-RATIONALE)");
    check(scripts(readyPadOf(a)).size()==scriptsBefore,"the Cancel that left the inspector also reached the page");
    check(!c.getNavigating()&&!c.onCommand(Keys.MEDIA_STOP,73000).getConsumed(),"after leaving the inspector the Pad did not hand Stop back to the radio");
    System.out.println("PASS actual Activity: the parked Reset button removes the stored mapping (no snapshot); the key inspector keeps a mapped Cancel for itself and Cancel leaves it");
  }
  static AgentPadHost readyPadOf(MainActivity a)throws Exception{return (AgentPadHost)get(a,"pad");}
  /** HOLOC-95 FQ5-RESELECT / NIT-MENU-REPORTED: "the page reports its menu" belongs to the live page, not to the tab. */
  static void menuReportedFollowsThePage()throws Exception {
    SpeechHost v=voice();AgentPadHost p=readyPad(v);MainActivity a=activity(v,p);preferences(a,new HashMap<>());
    invoke(a,"bindPadMenuReport",new Class[]{}); // the real onCreate wiring: a dropped report recomputes the navigation by itself
    put(a,"tab",PadTab.WINGMAN);put(a,"showingPad",true);put(p,"surface",AgentPadPolicy.SURFACE_WINGMAN);DriveControls c=(DriveControls)get(a,"controls");
    invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("menu_state","","","closed"));
    check(c.getCancelIdle()&&p.getMenuReported(),"idle Wingman did not hand Cancel back");
    // Re-selecting the Wingman tab that is already showing does not reload its page: Cancel stays the radio's.
    invoke(a,"showView",new Class[]{PadTab.class},PadTab.WINGMAN);
    check(c.getCancelIdle(),"re-selecting the Wingman tab left Cancel swallowed (FQ5-RESELECT)");
    // ...and a menu the page reports open stays open across it.
    invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("menu_state","","","open"));
    invoke(a,"showView",new Class[]{PadTab.class},PadTab.WINGMAN);
    check(!c.getCancelIdle()&&c.getNavigating(),"re-selecting the tab handed Cancel back with the page menu open");
    // A new page (reload, retry, an older pad that never reports) re-learns it.
    invoke(a,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("menu_state","","","closed"));check(p.getMenuReported(),"report lost");
    invoke(p,"pageStarted",new Class[]{android.webkit.WebView.class},(android.webkit.WebView)get(p,"web"));
    check(!p.getMenuReported(),"a reloaded page kept the old page's menu report (NIT-MENU-REPORTED)");
    check(!c.getCancelIdle(),"a page that stopped reporting still let Cancel pass until the next key (R4-MENU-REPORT-NO-RECOMPUTE)");
    // R4-MENU-REPORT-TAB-LEAK: the Pad page reports its menu too; switching Pad -> Wingman must not carry that report into the Wingman tab
    // (an older Wingman build never reports), so a mapped Cancel stays ours until the new page says it is idle.
    SpeechHost v2=voice();AgentPadHost p2=readyPad(v2);MainActivity a2=activity(v2,p2);preferences(a2,new HashMap<>());invoke(a2,"bindPadMenuReport",new Class[]{});
    DriveControls c2=(DriveControls)get(a2,"controls");c2.setActive(true);put(a2,"tab",PadTab.PAD);put(a2,"showingPad",true);put(p2,"surface","");
    invoke(a2,"onPadEvent",new Class[]{PadEvent.class},new PadEvent("menu_state","","","closed"));
    try{invoke(a2,"showView",new Class[]{PadTab.class},PadTab.WINGMAN);}catch(Throwable swapNeedsARealWebView){} // the probe cannot finish a WebView swap; teardown clears the report first
    check(get(a2,"tab")==PadTab.WINGMAN&&!p2.getMenuReported(),"the page swap did not drop the old page's menu report");
    c2.setActive(true); // syncWheel deactivated the controls (the probe Activity is not resumed); in production it is
    check(!c2.getCancelIdle()&&c2.onCommand(Keys.MEDIA_STOP,90000).getConsumed(),"the Pad page's menu report leaked into the Wingman tab (R4-MENU-REPORT-TAB-LEAK)");
    System.out.println("PASS actual Activity/AgentPadHost: the menu report follows the live page; same-tab re-select keeps it, a new page or a tab change clears it and recomputes Cancel at once");
  }
  /** HOLOC-95 NIT-REPAIR-NOTICE: the repair notice survives a dropped cue and is consumed only once it was heard to its end. */
  static void repairNoticeHeard()throws Exception {
    SpeechHost v=voice();DriveFeedback f=(DriveFeedback)alloc(DriveFeedback.class);android.os.Handler handler=new android.os.Handler();
    android.speech.tts.TextToSpeech engine=new android.speech.tts.TextToSpeech();engine.speaking=false;feedbackWith(f,v,engine,handler);
    v.getArbiter().setPrivateAllowed(()->true);android.os.SystemClock.now=1000;
    AgentPadHost p=readyPad(v);MainActivity a=activity(v,p);String notice="Saved key bindings were incomplete.";put(a,"mappingRepairNotice",notice);
    Utterance other=new Utterance("cue:other",SpeechKind.CUE,List.of(new SpeechPart.Say("Other cue")),null,0,null,Long.MAX_VALUE,false,0,null,null,false);
    put(v.getArbiter(),"current",other); // something else is speaking: the notice waits in the queue
    invoke(a,"speakRepairNotice",new Class[]{});
    check(v.getArbiter().getQueued().stream().anyMatch(q->q.getId().startsWith("mapping-repair:")),"the repair notice was not offered");
    check(get(a,"mappingRepairNotice")!=null,"the notice was consumed when merely offered");
    v.dropFeedback(); // leaving the screen drops queued cues
    check(get(a,"mappingRepairNotice")!=null,"a notice dropped by onPause was lost (NIT-REPAIR-NOTICE)");
    put(v.getArbiter(),"current",null);
    invoke(a,"speakRepairNotice",new Class[]{});
    Utterance u=v.getArbiter().getCurrent();
    if(u==null)u=v.getArbiter().getQueued().stream().filter(q->q.getId().startsWith("mapping-repair:")).findFirst().orElse(null);
    check(u!=null&&text(u).equals(notice),"the notice was not offered again after the drop");
    put(v.getArbiter(),"current",u);v.play(u);android.os.SystemClock.now+=SpeechTail.SPEECH_CHECK_MS;
    // The engine reports the end (the real TTS onDone path): the cue was heard, so the notice is consumed.
    var callbacks=(Map<String,Object>)get(f,"callbacks");check(!callbacks.isEmpty(),"the notice never reached the engine");
    for(Object cb:new ArrayList<>(callbacks.values()))((kotlin.jvm.functions.Function1<Boolean,Unit>)cb).invoke(true);
    check(get(a,"mappingRepairNotice")==null,"a notice heard to its end was kept for ever");
    System.out.println("PASS actual MainActivity/SpeechHost: the SR-3 repair notice survives a dropped cue and is consumed only when heard to its end");
  }
  static void microphoneReadinessBoundaries()throws Exception {
    List<Utterance> starts=new ArrayList<>();List<SpeechDecision> decisions=new ArrayList<>();
    SpeechHost v=observedVoice(starts,decisions);AgentPadHost p=readyPad(v);MainActivity a=activity(v,p);put(p,"activity",a);put(a,"resumed",true);
    android.os.SystemClock.now=50000;
    v.getArbiter().offer(new Utterance("reply:110",SpeechKind.REPLY,List.of(new SpeechPart.Say("reply"))));
    invoke(a,"refreshMicrophoneReadiness",new Class[]{});
    MicrophoneReadiness r=(MicrophoneReadiness)get(a,"microphoneReadiness");
    check(!r.getOfferOpen() && v.getArbiter().getQueued().size()==1,"unheard offer intercepted input");
    String id=(String)get(a,"microphoneOfferId");
    kotlin.jvm.functions.Function0<?> stale=(kotlin.jvm.functions.Function0<?>)((Map<?,?>)get(v,"heardCallbacks")).get(id);
    put(a,"hostUx",HostUx.Companion.getUNKNOWN());invoke(a,"refreshMicrophoneReadiness",new Class[]{});
    check(!r.getOfferOpen() && v.getArbiter().getQueued().isEmpty(),"stale cue survived restriction");
    v.getArbiter().finished("reply:110","");check(v.getArbiter().getCurrent()==null,"stale cue played after reply");
    check(!((Map<?,?>)get(v,"heardCallbacks")).containsKey(id),"SpeechHost retained cancelled readiness callback");
    stale.invoke();
    check(!r.getOfferOpen() && a.requests==0,"stale callback opened offer");
    put(a,"hostUx",HostUx.Companion.getPARKED());invoke(a,"refreshMicrophoneReadiness",new Class[]{});
    id=(String)get(a,"microphoneOfferId");
    check(!r.getOfferOpen(),"playing offer was prematurely active");
    ((kotlin.jvm.functions.Function0<?>)((Map<?,?>)get(v,"heardCallbacks")).get(id)).invoke();
    check(r.getOfferOpen(),"heard offer did not activate");
    invoke(a,"perform",new Class[]{DriveResult.class},new DriveResult(true,DriveAction.CANCEL,null));
    check(!r.getOfferOpen() && a.requests==0,"Cancel prompted");
    put(a,"hostUx",HostUx.Companion.getUNKNOWN());invoke(a,"microphoneRefused",new Class[]{});invoke(a,"microphoneRefused",new Class[]{});
    check(decisions.stream().filter(d->d.getAction().equals("queued")&&d.getId().startsWith("action:")).count()>=2,"repeated attempts suppressed");
    put(p,"captureAttempt","revoked:110");put(p,"correlatedCapture",true);put(p,"announcing",true);
    v.getArbiter().reset();v.getArbiter().arm(null,()->Unit.INSTANCE);
    invoke(p,"startNative",new Class[]{});
    check(v.getArbiter().getMic()==SpeechArbiter.Mic.IDLE && !p.recordingLive(),"revoked arming did not release mic");
    check(scripts(p).stream().anyMatch(x->x.contains("revoked:110")&&x.contains("permission_needed")&&!x.contains("announced")),"revoked attempt falsely marked spoken");
    System.out.println("PASS compiled Activity/arbiter: unheard and stale offer, queued reply invalidation, heard activation, Cancel, repeated refusals and revoked native arming");
  }
  static void focusRevocationAndOfferFailures()throws Exception {
    List<Utterance> started=new ArrayList<>(); SpeechHost v=observedVoice(started,new ArrayList<>());
    android.app.Activity ctx=(android.app.Activity)alloc(android.app.Activity.class); boolean[] grant={true},lost={false}; List<String> states=new ArrayList<>();
    FocusCapture focus=new FocusCapture(ctx,v,s->{states.add(s);return Unit.INSTANCE;},()->grant[0],()->{check(v.getArbiter().getMic()==SpeechArbiter.Mic.IDLE,"focus loss reported while arming");lost[0]=true;return Unit.INSTANCE;},s->Unit.INSTANCE);
    check(focus.start(),"focus did not arm"); android.speech.SpeechRecognizer engine=(android.speech.SpeechRecognizer)get(focus,"recognizer");
    check(v.getArbiter().getMic()==SpeechArbiter.Mic.ARMING,"focus not arming"); grant[0]=false;
    v.getArbiter().finished(v.getArbiter().getCurrent().getId(),"");
    List<Runnable> delayed=((android.os.Handler)get(v,"main")).delayed; delayed.get(delayed.size()-1).run();
    check(lost[0] && engine.cancelled && engine.destroyed && !engine.listening && !focus.getActive(),"revoked focus captured or failed cleanup");
    for(String failure:List.of("error:focus_denied","focus_lost")) {
      SpeechHost sv=voice();DriveFeedback feedback=(DriveFeedback)alloc(DriveFeedback.class);android.speech.tts.TextToSpeech tts=new android.speech.tts.TextToSpeech();feedbackWith(feedback,sv,tts,new android.os.Handler());
      SpeechArbiter.Output out=(SpeechArbiter.Output)Proxy.newProxyInstance(ReviewBoundaryProbe.class.getClassLoader(),new Class[]{SpeechArbiter.Output.class},(proxy,m,args)->{if(m.getName().equals("play"))sv.play((Utterance)args[0]);if(m.getName().equals("halt"))sv.halt((Utterance)args[0],(String)args[1]);if(m.getName().equals("decision"))sv.decision((SpeechDecision)args[0]);return null;});
      put(sv,"arbiter",new SpeechArbiter(()->android.os.SystemClock.now,out,()->android.os.SystemClock.now));AgentPadHost p=readyPad(sv); MainActivity a=activity(sv,p);put(p,"activity",a);put(a,"resumed",true);
      invoke(a,"refreshMicrophoneReadiness",new Class[]{});String id=(String)get(a,"microphoneOfferId");
      if(failure.equals("error:focus_denied")){Map<?,?> callbacks=(Map<?,?>)get(feedback,"callbacks");check(!callbacks.isEmpty(),"offer did not reach feedback");((kotlin.jvm.functions.Function1<Boolean,Unit>)callbacks.values().iterator().next()).invoke(false);}
      else sv.getArbiter().focusLost(id,"focus_lost",false);
      check(!((Map<?,?>)get(sv,"heardCallbacks")).containsKey(id) && !((MicrophoneReadiness)get(a,"microphoneReadiness")).getOfferOpen() && a.requests==0,"failed offer authorized consent: "+failure);
    }
    System.out.println("PASS compiled FocusCapture revocation releases arming before refusal; failed and interrupted offers have no heard callback");
  }
  static void microphoneRecovery()throws Exception {
    for(boolean recording:List.of(false,true)) {
      List<Utterance> starts=new ArrayList<>();SpeechHost v=observedVoice(starts,new ArrayList<>());AgentPadHost p=readyPad(v);MainActivity a=activity(v,p);put(p,"activity",a);put(a,"resumed",true);
      if(recording)v.getArbiter().recordingStarted();else v.getArbiter().arm(null,()->Unit.INSTANCE);
      invoke(a,"refreshMicrophoneReadiness",new Class[]{});check(v.getArbiter().getCurrent()==null && v.getArbiter().getQueued().isEmpty(),"busy cue played or queued");
      v.getArbiter().recordingEnded();invoke(a,"refreshMicrophoneReadiness",new Class[]{});String id=(String)get(a,"microphoneOfferId");check(id!=null,"idle offer lost");
      ((kotlin.jvm.functions.Function0<?>)((Map<?,?>)get(v,"heardCallbacks")).get(id)).invoke();invoke(a,"refreshMicrophoneReadiness",new Class[]{});check(((MicrophoneReadiness)get(a,"microphoneReadiness")).getOfferOpen() && starts.size()==1,"busy recovery repeated or failed");
    }
    SpeechHost v=voice();DriveFeedback feedback=(DriveFeedback)alloc(DriveFeedback.class);feedbackWith(feedback,v,new android.speech.tts.TextToSpeech(),new android.os.Handler());AgentPadHost p=readyPad(v);MainActivity a=activity(v,p);put(p,"activity",a);put(a,"resumed",true);
    v.setOnArbiterDecision(d->{try{invoke(a,"onMicrophoneSpeechDecision",new Class[]{SpeechDecision.class},d);}catch(Exception e){throw new RuntimeException(e);}return Unit.INSTANCE;});
    SpeechArbiter.Output out=(SpeechArbiter.Output)Proxy.newProxyInstance(ReviewBoundaryProbe.class.getClassLoader(),new Class[]{SpeechArbiter.Output.class},(proxy,m,args)->{if(m.getName().equals("decision"))v.decision((SpeechDecision)args[0]);return null;});
    put(v,"arbiter",new SpeechArbiter(()->android.os.SystemClock.now,out,()->android.os.SystemClock.now));android.os.SystemClock.now=100000;
    v.getArbiter().offer(new Utterance("long-reply",SpeechKind.REPLY,List.of(new SpeechPart.Say("reply"))));invoke(a,"refreshMicrophoneReadiness",new Class[]{});android.os.SystemClock.now+=40000;v.getArbiter().finished("long-reply","");
    invoke(a,"refreshMicrophoneReadiness",new Class[]{});String id=(String)get(a,"microphoneOfferId");check(id!=null && v.getArbiter().getCurrent()!=null,"expired offer not retried on idle observation");
    ((kotlin.jvm.functions.Function0<?>)((Map<?,?>)get(v,"heardCallbacks")).get(id)).invoke();invoke(a,"perform",new Class[]{DriveResult.class},new DriveResult(true,DriveAction.CANCEL,null));invoke(a,"refreshMicrophoneReadiness",new Class[]{});check(!((MicrophoneReadiness)get(a,"microphoneReadiness")).getOfferOpen() && get(a,"microphoneOfferId")==null,"dismissed offer repeated");
    System.out.println("PASS compiled Activity/arbiter busy and expired offer recover after idle, delivery and Cancel do not repeat");
  }
  static void queuedHandlerRecovery()throws Exception {
    for(String scenario:List.of("deliver", "restricted", "paused", "granted", "failure", "focus", "cancel-audio", "failed-audio", "drop-queued", "mic-idle", "invalidate-post")) {
      SpeechHost v=voice(); AgentPadHost p=readyPad(v); MainActivity a=activity(v,p);put(p,"activity",a);put(a,"resumed",true);
      android.os.Handler handler=(android.os.Handler)get(a,"main");handler.queued=true;
      v.setOnArbiterDecision(d->{try{invoke(a,"onMicrophoneSpeechDecision",new Class[]{SpeechDecision.class},d);}catch(Exception e){throw new RuntimeException(e);}return Unit.INSTANCE;});
      List<SpeechDecision> ds=new ArrayList<>();
      SpeechArbiter.Output out=(SpeechArbiter.Output)Proxy.newProxyInstance(ReviewBoundaryProbe.class.getClassLoader(),new Class[]{SpeechArbiter.Output.class},(proxy,m,args)->{if(m.getName().equals("decision")){ds.add((SpeechDecision)args[0]);v.decision((SpeechDecision)args[0]);}return null;});
      SpeechArbiter arb=new SpeechArbiter(()->android.os.SystemClock.now,out,()->android.os.SystemClock.now);put(v,"arbiter",arb);
      android.os.SystemClock.now=100000;arb.offer(new Utterance("reply-r6",SpeechKind.REPLY,List.of(new SpeechPart.Say("reply"))));
      invoke(a,"refreshMicrophoneReadiness",new Class[]{});String old=(String)get(a,"microphoneOfferId");
      arb.offer(new Utterance("later-r6",SpeechKind.CUE,List.of(new SpeechPart.Say("guidance"))));android.os.SystemClock.now+=40000;arb.finished("reply-r6","");handler.drain();
      check(arb.getCurrent()!=null && arb.getCurrent().getId().equals("later-r6"),"retry interrupted following cue");
      check(ds.stream().anyMatch(d->d.getAction().equals("drop")&&d.getId().equals(old)),"offer did not expire");
      if(scenario.equals("restricted"))put(a,"hostUx",HostUx.Companion.getUNKNOWN());
      if(scenario.equals("paused"))put(a,"resumed",false);
      if(scenario.equals("granted"))a.permission=0;
      if(scenario.equals("focus")) arb.focusLost("later-r6","audio_focus_loss",false);
      else if(scenario.equals("cancel-audio")) arb.cancel("later-r6","stopped");
      else if(scenario.equals("failed-audio")) arb.finished("later-r6","error:focus_denied");
      else if(scenario.equals("drop-queued")) {
        arb.recordingStarted(); handler.drain();
        arb.offer(new Utterance("waiting-drop",SpeechKind.CUE,List.of(new SpeechPart.Say("waiting"))));
        arb.recordingEnded();handler.drain();
        arb.cancel("waiting-drop","stopped");
      } else if(scenario.equals("mic-idle")) {arb.recordingStarted();handler.drain();arb.recordingEnded();}
      else arb.finished("later-r6","");
      if(scenario.equals("invalidate-post"))invoke(a,"cancelMicrophoneOffer",new Class[]{});
      handler.drain();
      if(scenario.equals("restricted") || scenario.equals("paused") || scenario.equals("granted") || scenario.equals("invalidate-post")){check(arb.getCurrent()==null && get(a,"microphoneOfferId")==null && a.requests==0,"stale context retried: "+scenario);continue;}
      String id=(String)get(a,"microphoneOfferId");check(id!=null,"idle callback did not queue recovery: "+scenario);
      if(arb.getCurrent()==null){check(arb.getQueued().stream().anyMatch(u->u.getId().equals(id)),"recovery lost during halt drain");android.os.SystemClock.now+=1000;arb.tick();handler.drain();}
      check(arb.getCurrent()!=null && arb.getCurrent().getId().equals(id),"idle callback did not recover offer: "+scenario);
      if(scenario.equals("failure")){arb.finished(id,"error:focus_denied");handler.drain();check(arb.getCurrent()==null && get(a,"microphoneOfferId")==null && handler.posted.isEmpty(),"failed offer retried itself");continue;}
      ((kotlin.jvm.functions.Function0<?>)((Map<?,?>)get(v,"heardCallbacks")).get(id)).invoke();arb.finished(id,"");handler.drain();
      check(((MicrophoneReadiness)get(a,"microphoneReadiness")).getOfferOpen(),"completed offer not active");
      invoke(a,"perform",new Class[]{DriveResult.class},new DriveResult(true,DriveAction.CANCEL,null));handler.drain();
      arb.offer(new Utterance("after-cancel",SpeechKind.CUE,List.of(new SpeechPart.Say("other"))));arb.finished("after-cancel","");handler.drain();
      check(get(a,"microphoneOfferId")==null && !((MicrophoneReadiness)get(a,"microphoneReadiness")).getOfferOpen() && a.requests==0,"Cancel repeated or requested consent");
      check(ds.stream().filter(d->d.getAction().equals("start")&&d.getId().startsWith("microphone-offer:")).count()==1,"recovery repeated");
    }
    System.out.println("PASS actual Activity decision -> queued Handler: reply, expired offer, following cue, idle recovery once; restriction/pause/grant, failure and Cancel");
  }
  static Object unavailableAccess()throws Exception {
    Object access=fixtureNativeAccess(), coordinator=get(access,"coordinator");
    Class<?> resolver=Class.forName("sh.delo.holocene.auto.CredentialResolver");
    put(coordinator,"resolver",Proxy.newProxyInstance(ReviewBoundaryProbe.class.getClassLoader(),new Class[]{resolver},(p,m,a)->null));
    return access;
  }
  static void productionEnrollmentWheel(MainActivity a)throws Exception {
    Method factory=Arrays.stream(MainActivity.class.getDeclaredMethods()).filter(m->m.getName().matches("enrollmentWheel_delegate\\$lambda\\$[0-9]+") && m.getReturnType().getSimpleName().equals("EnrollmentWheelCoordinator")).findFirst().orElseThrow();
    factory.setAccessible(true);
    put(a,"enrollmentWheel$delegate",kotlin.LazyKt.lazy(()->{try{return factory.invoke(null,a);}catch(Exception e){throw new RuntimeException(e);}}));
  }
  static void sessionPress(WheelSession session,int code,int action,int repeat)throws Exception {
    android.view.KeyEvent event=new android.view.KeyEvent(action,code,repeat);
    check(android.media.session.MediaSession.latest.callback.onMediaButtonEvent(new android.content.Intent().putExtra(android.content.Intent.EXTRA_KEY_EVENT,event)),"session key not consumed");
  }
  static void integratedCarHost()throws Exception {
    for(String scenario:List.of("cancel","confirm","session-short","session-hold","custom-short","custom-hold","custom-activity-short","custom-activity-hold","unheard","denial","restriction","pause","grant","no-loop","overlap")) {
      SpeechHost v=voice();AgentPadHost p=readyPad(v);MainActivity a=activity(v,p);preferences(a,new HashMap<>());put(p,"activity",a);put(a,"resumed",true);put(a,"showingPad",true);put(a,"tab",PadTab.WINGMAN);
      Object access=unavailableAccess();put(a,"nativeAccess$delegate",kotlin.LazyKt.lazy(()->access));productionEnrollmentWheel(a);
      put(a,"tabs",new android.widget.LinearLayout(a));put(p,"container",new android.widget.FrameLayout());
      DriveFeedback feedback=(DriveFeedback)alloc(DriveFeedback.class);feedbackWith(feedback,v,new android.speech.tts.TextToSpeech(),new android.os.Handler());
      android.os.Handler h=(android.os.Handler)get(a,"main");h.queued=true;
      List<SpeechDecision> ds=new ArrayList<>();
      v.setOnArbiterDecision(d->{try{invoke(a,"onMicrophoneSpeechDecision",new Class[]{SpeechDecision.class},d);}catch(Exception e){throw new RuntimeException(e);}return Unit.INSTANCE;});
      SpeechArbiter.Output out=(SpeechArbiter.Output)Proxy.newProxyInstance(ReviewBoundaryProbe.class.getClassLoader(),new Class[]{SpeechArbiter.Output.class},(proxy,m,args)->{if(m.getName().equals("decision")){ds.add((SpeechDecision)args[0]);v.decision((SpeechDecision)args[0]);}return null;});
      SpeechArbiter arb=new SpeechArbiter(()->android.os.SystemClock.now,out,()->android.os.SystemClock.now);put(v,"arbiter",arb);
      CarHost host=(CarHost)invoke(a,"createCarHost",new Class[]{});
      android.os.SystemClock.now=100000;
      host.apply(new android.car.drivingstate.CarUxRestrictions(true,511));
      String enrollment=(String)get(a,"enrollmentGuidanceId");
      check(enrollment!=null,"unavailable enrollment did not offer driving guidance");
      kotlin.jvm.functions.Function0<?> stale=(kotlin.jvm.functions.Function0<?>)((Map<?,?>)get(v,"heardCallbacks")).get(enrollment);
      if(scenario.equals("overlap")) {
        DriveControls wheel=(DriveControls)get(a,"controls");wheel.setActive(true);
        DriveResult record=wheel.onCommand(Keys.MEDIA_PLAY_PAUSE,android.os.SystemClock.now+100);
        invoke(a,"perform",new Class[]{DriveResult.class},record);h.drain();
        android.os.SystemClock.now+=1000;arb.tick();h.drain();
        check(arb.getCurrent()!=null && text(arb.getCurrent()).contains("Microphone access is off"),"pre-heard unavailable page did not refuse missing microphone");
        check(a.requests==0&&!p.recordingLive(),"pre-heard record prompted or captured");
        arb.finished(arb.getCurrent().getId(),"");h.drain();
      }
      int drivingReads=a.permissionReads;
      host.apply(new android.car.drivingstate.CarUxRestrictions(true,HostUx.NO_SETUP | HostUx.NO_VIDEO));h.drain();
      check(a.permissionReads>drivingReads && a.requests==0,"changed driving restriction skipped grant reread or prompted");
      host.apply(new android.car.drivingstate.CarUxRestrictions(scenario.equals("overlap"),0));h.drain();
      String mic=(String)get(a,"microphoneOfferId");
      check(mic!=null,"park transition lost offer after enrollment teardown: "+scenario);
      int reads=a.permissionReads;
      host.apply(new android.car.drivingstate.CarUxRestrictions(scenario.equals("overlap"),0));h.drain();
      check(a.permissionReads>reads,"unchanged UX callback skipped grant reread");
      check(mic.equals(get(a,"microphoneOfferId")),"duplicate unchanged host callback replaced offer");
      reads=a.permissionReads;
      android.car.drivingstate.CarUxRestrictions changed=new android.car.drivingstate.CarUxRestrictions(scenario.equals("overlap"),0);changed.maxLength=17;host.apply(changed);h.drain();
      check(a.permissionReads>reads,"changed UX callback skipped grant reread");
      check(mic.equals(get(a,"microphoneOfferId")),"changed limits with same mode replaced offer");
      check(ds.stream().noneMatch(d->d.getId().equals(mic)&&d.getAction().equals("halt")&&d.getReason().equals("reset")),"park teardown reset newly started offer");
      stale.invoke();
      check(!((SpokenActions)get(a,"spokenActions")).getOpen(),"stale enrollment guidance took microphone wheel");
      if(arb.getCurrent()==null){android.os.SystemClock.now+=1000;arb.tick();h.drain();}
      check(arb.getCurrent()!=null&&arb.getCurrent().getId().equals(mic),"mic offer not current after park: "+scenario);
      kotlin.jvm.functions.Function0<?> heard=(kotlin.jvm.functions.Function0<?>)((Map<?,?>)get(v,"heardCallbacks")).get(mic);
      DriveControls wheel=(DriveControls)get(a,"controls");wheel.setActive(true);
      KeyInspector inspector=(KeyInspector)alloc(KeyInspector.class);put(inspector,"buffer",new KeyLogBuffer(200));put(inspector,"dedupe",new KeyRouteDedupe());put(inspector,"io",(java.util.concurrent.ExecutorService)java.lang.reflect.Proxy.newProxyInstance(ReviewBoundaryProbe.class.getClassLoader(),new Class[]{java.util.concurrent.ExecutorService.class},(pr,method,args)->null));put(a,"inspector",inspector);put(a,"learnSwallowed",new HashSet<Integer>());
      if(scenario.equals("unheard")){a.dispatchKeyEvent(new android.view.KeyEvent(0,Keys.MEDIA_PLAY_PAUSE,0));android.os.SystemClock.now+=100;a.dispatchKeyEvent(new android.view.KeyEvent(1,Keys.MEDIA_PLAY_PAUSE,0));h.drain();check(a.requests==0&&!p.recordingLive(),"unheard Confirm requested consent or recorded");continue;}
      if(scenario.equals("restriction")){host.apply(new android.car.drivingstate.CarUxRestrictions(true,511));heard.invoke();a.dispatchKeyEvent(new android.view.KeyEvent(0,Keys.MEDIA_PLAY_PAUSE,0));android.os.SystemClock.now+=100;a.dispatchKeyEvent(new android.view.KeyEvent(1,Keys.MEDIA_PLAY_PAUSE,0));h.drain();check(!((MicrophoneReadiness)get(a,"microphoneReadiness")).getOfferOpen()&&a.requests==0,"restricted stale callback prompted");continue;}
      if(scenario.equals("pause")){put(a,"resumed",false);invoke(a,"cancelMicrophoneOffer",new Class[]{});heard.invoke();a.dispatchKeyEvent(new android.view.KeyEvent(0,Keys.MEDIA_PLAY_PAUSE,0));android.os.SystemClock.now+=100;a.dispatchKeyEvent(new android.view.KeyEvent(1,Keys.MEDIA_PLAY_PAUSE,0));h.drain();check(!((MicrophoneReadiness)get(a,"microphoneReadiness")).getOfferOpen()&&a.requests==0,"paused stale callback prompted");continue;}
      if(scenario.equals("grant")){a.permission=0;heard.invoke();a.dispatchKeyEvent(new android.view.KeyEvent(0,Keys.MEDIA_PLAY_PAUSE,0));android.os.SystemClock.now+=100;a.dispatchKeyEvent(new android.view.KeyEvent(1,Keys.MEDIA_PLAY_PAUSE,0));h.drain();check(!((MicrophoneReadiness)get(a,"microphoneReadiness")).getOfferOpen()&&a.requests==0&&!p.recordingLive(),"grant opened offer or started capture");continue;}
      if(scenario.equals("no-loop")){arb.finished(mic,"error:focus_denied");h.drain();check(get(a,"microphoneOfferId")==null&&h.posted.isEmpty()&&a.requests==0,"denied focus retried itself");continue;}
      heard.invoke();arb.finished(mic,"");h.drain();
      check(((MicrophoneReadiness)get(a,"microphoneReadiness")).getOfferOpen(),"heard offer not armed");
      if(scenario.equals("overlap")){invoke(a,"resumeEnrollmentGuidance",new Class[]{});check(!((SpokenActions)get(a,"spokenActions")).getOpen()&&get(a,"enrollmentGuidanceId")==null,"enrollment guidance overlapped microphone owner");}
      boolean doConfirm=scenario.equals("confirm")||scenario.equals("denial")||scenario.endsWith("short");
      DriveAction action=doConfirm?DriveAction.TOGGLE_RECORD:DriveAction.CANCEL;
      if(scenario.equals("confirm") || scenario.equals("cancel") || scenario.startsWith("session-") || scenario.startsWith("custom-")) {
        boolean sessionRoute=scenario.startsWith("session-")||(scenario.startsWith("custom-")&&!scenario.startsWith("custom-activity-"));
        boolean hold=scenario.equals("cancel")||scenario.endsWith("hold");
        int key=scenario.startsWith("custom-")?Keys.F7:Keys.MEDIA_PLAY_PAUSE;
        if(scenario.startsWith("custom-")) wheel.setMapping(KeyMapping.Companion.getDEFAULT().bind(key,DriveAction.TOGGLE_RECORD,false).bind(key,DriveAction.CANCEL,true));
        WheelSession session=null;
        if(sessionRoute){session=new WheelSession(a,(code,act,rep,ev)->{try{return (Boolean)invoke(a,"sessionKey",new Class[]{int.class,int.class,int.class,android.view.KeyEvent.class},code,act,rep,ev);}catch(Exception e){throw new RuntimeException(e);}},(name,code)->Unit.INSTANCE);session.acquire();}
        android.os.SystemClock.now+=1000;
        if(sessionRoute)sessionPress(session,key,0,0);else check(a.dispatchKeyEvent(new android.view.KeyEvent(0,key,0)),"activity down not consumed");
        check(((MicrophoneReadiness)get(a,"microphoneReadiness")).getOfferOpen(),"DOWN stole offer");
        if(hold){android.os.SystemClock.now+=800;if(sessionRoute)sessionPress(session,key,0,1);else check(a.dispatchKeyEvent(new android.view.KeyEvent(0,key,1)),"activity repeat not consumed");}
        else android.os.SystemClock.now+=100;
        if(sessionRoute){sessionPress(session,key,1,0);session.release();}else check(a.dispatchKeyEvent(new android.view.KeyEvent(1,key,0)),"activity up not consumed");
      } else invoke(a,"perform",new Class[]{DriveResult.class},new DriveResult(true,action,null));
      h.drain();
      check(a.requests==(action==DriveAction.TOGGLE_RECORD?1:0),"wrong consent owner: "+scenario);
      check(!p.recordingLive()&&arb.getMic()==SpeechArbiter.Mic.IDLE,"offer action captured audio");
      if(scenario.equals("denial")){a.onRequestPermissionsResult(4,new String[]{"android.permission.RECORD_AUDIO"},new int[]{-1});h.drain();check(a.requests==1&&!p.recordingLive(),"denial retried or captured");}
      check(ds.stream().filter(d->d.getId().equals(mic)&&d.getAction().equals("start")).count()==1,"offer repeated");
    }
    System.out.println("PASS Activity CarHost.apply actual callback order, unavailable enrollment, registered speech callback and FIFO Handler: microphone/enrollment ownership, heard, Cancel, Confirm, denial, restricted/pause/grant stale callbacks, no focus-denial loop");
  }
  public static void main(String[]args)throws Exception{realGrantBoundaries();if(args.length==1&&args[0].equals("--grant-cues-only")){grantCueRecovery();grantCueHostReset();grantCueDeniedFocus();grantCueLongReplyExpiry();grantCueAdmissionClock();return;}integratedCarHost();queuedHandlerRecovery();microphoneRecovery();focusRevocationAndOfferFailures();microphoneReadinessBoundaries();capture();navigation();tail();armingFallback();privateParts();autoStop();legacyAndPermission();mappingUpdates();hondaConsent();hondaSpeech();roundTwoMappings();roundTwoConsentPause();shortCueEndLost();shortPublicReadbackEndLost();idleDoneGrace();privateDroppedAndHeld();queuedPrivateCancelled();pendingPermissionSignal();grantCueOnce();permissionEventTruth();grantCueRecovery();grantCueHostReset();grantCueDeniedFocus();grantCueLongReplyExpiry();grantCueAdmissionClock();pageStartedGuard();incompleteStoredMapping();wingmanIdleCancel();focusStateOwner();idleCancelAndInspection();parkedResetAndInspector();menuReportedFollowsThePage();repairNoticeHeard();}
}
