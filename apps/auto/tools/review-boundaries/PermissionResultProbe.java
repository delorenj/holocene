import java.util.*;
import kotlin.Unit;
import sh.delo.holocene.auto.*;

/** Compiled Activity/AgentPad callbacks; framework and audio effects are stubbed, not device proof. */
public class PermissionResultProbe {
  static void check(boolean value, String message) { if (!value) throw new AssertionError(message); }
  static Object get(Object o, String name)throws Exception { return ReviewBoundaryProbe.get(o,name); }
  static void put(Object o,String name,Object v)throws Exception { ReviewBoundaryProbe.put(o,name,v); }
  static Object call(Object o,String name,Class<?>[] t,Object... a)throws Exception { return ReviewBoundaryProbe.invoke(o,name,t,a); }
  static MainActivity setup(SpeechHost voice,AgentPadHost pad,boolean context,boolean ready)throws Exception {
    return setup(voice,pad,context,ready,true);
  }
  static MainActivity setup(SpeechHost voice,AgentPadHost pad,boolean context,boolean ready,boolean replaceFeedback)throws Exception {
    MainActivity a=(MainActivity)ReviewBoundaryProbe.alloc(MainActivity.class); a.ui=new ArrayList<>(); a.permission=-1;
    put(a,"voice",voice); put(a,"main",new android.os.Handler()); put(a,"pad",pad); put(a,"microphoneConsent",get(pad,"microphoneConsent")); put(a,"hostUx",HostUx.Companion.getPARKED());
    put(a,"session",new DiagnosticSession()); put(a,"controls",new DriveControls()); put(a,"spokenActions",new SpokenActions()); put(a,"tab",PadTab.DIAGNOSTICS); put(a,"lastWheelAt",0L);
    ReviewBoundaryProbe.preferences(a,new HashMap<>()); if(context) put(a,"carHost",ReviewBoundaryProbe.alloc(CarHost.class));
    if(replaceFeedback){DriveFeedback f=(DriveFeedback)ReviewBoundaryProbe.alloc(DriveFeedback.class); ReviewBoundaryProbe.feedbackWith(f,voice,new android.speech.tts.TextToSpeech(),new android.os.Handler()); put(f,"ready",ready);}
    put(pad,"activity",a); put(pad,"onMicrophoneResult",(kotlin.jvm.functions.Function1<String,Unit>)text->{try{call(a,"speakMicrophoneResult",new Class[]{String.class},text);}catch(Exception e){throw new RuntimeException(e);}return Unit.INSTANCE;});
    pad.setOnPadEvent(ev->{try{call(a,"onPadEvent",new Class[]{PadEvent.class},ev);}catch(Exception e){throw new RuntimeException(e);}return Unit.INSTANCE;});
    voice.setOnArbiterDecision(d->{try{call(a,"onMicrophoneSpeechDecision",new Class[]{SpeechDecision.class},d);}catch(Exception e){throw new RuntimeException(e);}return Unit.INSTANCE;});
    check((boolean)call(a,"speaking",new Class[]{})==context,"context fixture"); return a;
  }
  static void finish(SpeechHost voice) { if(voice.getArbiter().getCurrent()!=null)voice.getArbiter().finished(voice.getArbiter().getCurrent().getId(),""); android.os.SystemClock.now+=1000;voice.getArbiter().tick(); }
  static int start(String owner,MainActivity a,AgentPadHost pad)throws Exception {
    Object bridge=ReviewBoundaryProbe.bridge(pad);
    switch(owner) {
      case "pregrant": call(a,"hasMicPermission",new Class[]{}); return 4;
      case "native": call(bridge,"beginCapture",new Class[]{String.class,String.class},"attempt","Alpha");return 3;
      case "focus": put(pad,"surface",AgentPadPolicy.SURFACE_WINGMAN);call(bridge,"captureFocus",new Class[]{});return 5;
      case "web": call(pad,"requestWebAudio",new Class[]{android.webkit.PermissionRequest.class},new android.webkit.PermissionRequest());return 2;
      default: throw new AssertionError(owner);
    }
  }
  static void matrix(String owner,int result,boolean context,boolean busy,boolean expired)throws Exception {
    android.os.SystemClock.now=100000; List<Utterance> starts=new ArrayList<>(); SpeechHost voice=ReviewBoundaryProbe.observedVoice(starts,new ArrayList<>()); AgentPadHost pad=ReviewBoundaryProbe.readyPad(voice); MainActivity a=setup(voice,pad,context,true);
    int code=start(owner,a,pad); check(a.requests==1&&a.requestCode==code,"request "+owner);
    if(owner.equals("pregrant")){voice.dropFeedback();starts.clear();android.os.SystemClock.now+=1000;voice.getArbiter().tick();}
    if(busy) voice.getArbiter().offer(new Utterance("reply",SpeechKind.REPLY,List.of(new SpeechPart.Say("reply"))));
    int before=starts.size();a.permission=result;a.onRequestPermissionsResult(code,new String[]{"android.permission.RECORD_AUDIO"},new int[]{result});
    check(starts.size()-before==((context&&!busy)?1:0),"answer "+owner+" "+result+" "+context+" busy="+busy);
    check(voice.getArbiter().getQueued().size()==((context&&busy)?1:0),"queue "+owner);
    if(busy && expired) android.os.SystemClock.now+=30001;
    if(busy) finish(voice);
    int expected=context && (!busy || !expired) ? 1:0;
    long count=starts.stream().filter(u->u.getId().startsWith("permission-result:")).count();
    check(count==expected,"delivery "+owner+" context="+context+" busy="+busy+" expiry="+expired+" count="+count);
    finish(voice);finish(voice);
    check(starts.stream().filter(u->u.getId().startsWith("permission-result:")).count()==expected,"replayed "+owner);
  }
  static void paused(int result,boolean context)throws Exception {
    android.os.SystemClock.now=100000;List<Utterance> starts=new ArrayList<>();SpeechHost v=ReviewBoundaryProbe.observedVoice(starts,new ArrayList<>());AgentPadHost p=ReviewBoundaryProbe.readyPad(v);MainActivity a=setup(v,p,context,true);
    put(a,"showingPad",true);put(a,"tab",PadTab.PAD);put(a,"resumed",true);put(a,"timers",new android.os.Handler());KeyInspector inspector=(KeyInspector)ReviewBoundaryProbe.alloc(KeyInspector.class);put(inspector,"buffer",new KeyLogBuffer(200));put(inspector,"main",new android.os.Handler());put(a,"inspector",inspector);
    start("native",a,p);call(a,"onPause",new Class[]{});a.permission=result;a.onRequestPermissionsResult(3,new String[]{"android.permission.RECORD_AUDIO"},new int[]{result});int count=starts.size();call(a,"onResume",new Class[]{});finish(v);check(starts.size()==count,"pause replay");check(ReviewBoundaryProbe.scripts(p).toString().contains(result==0?"permission_granted_retry":"permission_denied"),"resume status missing");
  }
  static void webFollow(int result,boolean initial,boolean changed,boolean busy)throws Exception {
    android.os.SystemClock.now=100000;List<Utterance> starts=new ArrayList<>();SpeechHost v=ReviewBoundaryProbe.observedVoice(starts,new ArrayList<>());AgentPadHost p=ReviewBoundaryProbe.readyPad(v);MainActivity a=setup(v,p,initial,true);Object bridge=ReviewBoundaryProbe.bridge(p);call(bridge,"beginWebCapture",new Class[]{String.class},"web-A");android.webkit.PermissionRequest req=new android.webkit.PermissionRequest();call(p,"requestWebAudio",new Class[]{android.webkit.PermissionRequest.class},req);a.permission=result;a.onRequestPermissionsResult(2,new String[]{"android.permission.RECORD_AUDIO"},new int[]{result});check(req.denied&&!req.granted,"web outcome changed");
    if(changed){finish(v);put(a,"carHost",ReviewBoundaryProbe.alloc(CarHost.class));}
    if(busy && v.getArbiter().getCurrent()==null)v.getArbiter().offer(new Utterance("reply",SpeechKind.REPLY,List.of(new SpeechPart.Say("reply"))));
    DriveControls controls=(DriveControls)get(a,"controls");controls.setActive(true);controls.onCommand(Keys.ENTER,android.os.SystemClock.now);check(controls.locked(android.os.SystemClock.now+1),"test lock missing");
    int count=starts.size();Object page=get(p,"web");String nonce=(String)get(p,"digestPageNonce");call(p,"deliverPadEvent",new Class[]{PadEvent.class,android.webkit.WebView.class,String.class},new PadEvent("failed","web-A","","NotAllowedError"),page,nonce);
    check(!controls.locked(android.os.SystemClock.now+1),"followup did not release lock");
    if(initial||changed) check(starts.stream().skip(count).anyMatch(u->u.getParts().stream().anyMatch(x->x instanceof SpeechPart.Tone)) || v.getArbiter().getQueued().stream().anyMatch(u->u.getParts().stream().anyMatch(x->x instanceof SpeechPart.Tone)),"error tone missing");
    for(Utterance u:v.getArbiter().getQueued())check(ReviewBoundaryProbe.text(u).isEmpty(),"followup queued speech");
    for(int i=count;i<starts.size();i++)check(ReviewBoundaryProbe.text(starts.get(i)).isEmpty(),"followup spoke");
    finish(v);finish(v);for(int i=count;i<starts.size();i++)check(ReviewBoundaryProbe.text(starts.get(i)).isEmpty(),"late followup speech");
    put(a,"carHost",ReviewBoundaryProbe.alloc(CarHost.class));call(p,"deliverPadEvent",new Class[]{PadEvent.class,android.webkit.WebView.class,String.class},new PadEvent("failed","","","NotAllowedError"),page,nonce);finish(v);check(starts.stream().anyMatch(u->ReviewBoundaryProbe.text(u).contains("Microphone unavailable")),"later unrelated failure suppressed");
  }
  static void staleAndHalt(String owner,int result,boolean halt)throws Exception {
    android.os.SystemClock.now=100000;List<Utterance> starts=new ArrayList<>();SpeechHost v=ReviewBoundaryProbe.observedVoice(starts,new ArrayList<>());AgentPadHost p=ReviewBoundaryProbe.readyPad(v);MainActivity a=setup(v,p,true,true);
    int code=start(owner,a,p);if(owner.equals("pregrant")){v.dropFeedback();starts.clear();android.os.SystemClock.now+=1000;v.getArbiter().tick();}
    v.getArbiter().offer(new Utterance("reply",SpeechKind.REPLY,List.of(new SpeechPart.Say("reply"))));a.permission=result;a.onRequestPermissionsResult(code,new String[]{"android.permission.RECORD_AUDIO"},new int[]{result});
    check(v.getArbiter().getQueued().size()==1,"result missing before invalidation");
    if(halt)v.dropFeedback();else a.permission=result==0?-1:0;
    finish(v);finish(v);check(starts.stream().noneMatch(u->u.getId().startsWith("permission-result:")),"stale/halted result played "+owner);
  }
  static void newerResult()throws Exception {
    android.os.SystemClock.now=100000;List<Utterance> starts=new ArrayList<>();SpeechHost v=ReviewBoundaryProbe.observedVoice(starts,new ArrayList<>());AgentPadHost p=ReviewBoundaryProbe.readyPad(v);MainActivity a=setup(v,p,true,true);
    int code=start("pregrant",a,p);v.dropFeedback();starts.clear();android.os.SystemClock.now+=1000;v.getArbiter().tick();v.getArbiter().offer(new Utterance("reply",SpeechKind.REPLY,List.of(new SpeechPart.Say("reply"))));
    a.permission=-1;a.onRequestPermissionsResult(code,new String[]{"android.permission.RECORD_AUDIO"},new int[]{-1});check(v.getArbiter().getQueued().size()==1,"denial did not queue");
    start("pregrant",a,p);a.permission=0;a.onRequestPermissionsResult(code,new String[]{"android.permission.RECORD_AUDIO"},new int[]{0});check(v.getArbiter().getQueued().stream().filter(u->u.getId().startsWith("permission-result:")).count()==1,"new grant did not replace denial");finish(v);finish(v);finish(v);
    List<String> result=starts.stream().filter(u->u.getId().startsWith("permission-result:")).map(ReviewBoundaryProbe::text).toList();check(result.size()==1&&result.get(0).contains("granted"),"stale denial after newer grant: "+result);
  }
  static void reordered()throws Exception {
    android.os.SystemClock.now=100000;List<Utterance> starts=new ArrayList<>();SpeechHost v=ReviewBoundaryProbe.observedVoice(starts,new ArrayList<>());AgentPadHost p=ReviewBoundaryProbe.readyPad(v);MainActivity a=setup(v,p,true,true);Object b=ReviewBoundaryProbe.bridge(p),page=get(p,"web");String nonce=(String)get(p,"digestPageNonce");
    call(b,"beginWebCapture",new Class[]{String.class},"A");call(p,"requestWebAudio",new Class[]{android.webkit.PermissionRequest.class},new android.webkit.PermissionRequest());a.permission=-1;a.onRequestPermissionsResult(2,new String[]{"android.permission.RECORD_AUDIO"},new int[]{-1});finish(v);
    call(p,"deliverPadEvent",new Class[]{PadEvent.class,android.webkit.WebView.class,String.class},new PadEvent("failed","unrelated","","NotAllowedError"),page,nonce);finish(v);check(starts.stream().anyMatch(u->ReviewBoundaryProbe.text(u).contains("Microphone unavailable")),"unrelated failure suppressed");
    int count=starts.size();call(p,"deliverPadEvent",new Class[]{PadEvent.class,android.webkit.WebView.class,String.class},new PadEvent("failed","A","","NotAllowedError"),page,nonce);finish(v);check(starts.stream().skip(count).allMatch(u->ReviewBoundaryProbe.text(u).isEmpty()),"correlated A spoke after unrelated error");
  }
  static void composedCold(int result,String scenario)throws Exception {
    android.os.SystemClock.now=900000;
    android.content.Context context=new android.content.Context();SpeechHost v=new SpeechHost(context);AgentPadHost p=ReviewBoundaryProbe.readyPad(v);MainActivity a=setup(v,p,true,true,false);
    List<SpeechDecision> decisions=new ArrayList<>();v.setOnArbiterDecision(d->{decisions.add(d);try{call(a,"onMicrophoneSpeechDecision",new Class[]{SpeechDecision.class},d);}catch(Exception e){throw new RuntimeException(e);}return Unit.INSTANCE;});
    DriveFeedback f=v.getFeedback();f.prepare();android.speech.tts.TextToSpeech engine=android.speech.tts.TextToSpeech.latest;
    if(scenario.equals("ready"))engine.initialized();
    int code=start("native",a,p);a.permission=result;a.onRequestPermissionsResult(code,new String[]{"android.permission.RECORD_AUDIO"},new int[]{result});
    String id=(String)get(a,"permissionResultId");check(id!=null,"result not admitted "+scenario);
    if(!scenario.equals("ready"))check(((List<?>)get(f,"queued")).size()==1&&engine.spoken.isEmpty(),"cold path not queued");
    switch(scenario){
      case "revoke":a.permission=result==0?-1:0;break;
      case "observed-cycle":a.permission=result==0?-1:0;call(a,"microphoneGranted",new Class[]{});a.permission=result;break;
      case "cancel":v.getArbiter().cancel(id,"test_cancel");break;
      case "context":put(a,"carHost",null);break;
      case "expired":android.os.SystemClock.now+=SpeechArbiter.CUE_WAIT_MS+1;break;
      case "timeout":android.os.SystemClock.now+=SpeechArbiter.CUE_WAIT_MS+1;((android.os.Handler)get(f,"main")).delayed.remove(0).run();break;
      case "deadline":android.os.SystemClock.now+=SpeechArbiter.CUE_WAIT_MS;break;
      case "halt":v.dropFeedback();break;
      case "reset":v.reset();break;
      case "newer":call(a,"speakMicrophoneResult",new Class[]{String.class},"new result");break;
    }
    if(!scenario.equals("ready"))engine.initialized();
    if(scenario.equals("newer")){android.os.SystemClock.now+=SpeechArbiter.HALT_DRAIN_MS+1;v.getArbiter().tick();}
    boolean allowed=Set.of("ready","cold","deadline","newer").contains(scenario);
    check(engine.spoken.size()==(allowed?1:0),"TTS admission "+scenario+" "+engine.spoken);
    if(scenario.equals("newer"))check(engine.spoken.get(0).equals("new result"),"older result survived replacement");
    if(!allowed)check(decisions.stream().anyMatch(d->d.getId().equals(id)&&Set.of("end","halt","drop").contains(d.getAction())),"real host did not forward terminal "+scenario);
    if(scenario.equals("timeout"))check(!(boolean)get(a,"permissionGrantCueReported"),"timeout falsely reported grant heard");
    if(!allowed)check(get(a,"permissionResultId")==null,"Activity retained terminal result "+scenario);
    call(f,"drain",new Class[]{});check(engine.spoken.size()==(allowed?1:0),"cold replay "+scenario);
  }
  public static void main(String[] args)throws Exception {
    for(int result:List.of(-1,0))for(String scenario:List.of("ready","cold","deadline","expired","timeout","revoke","observed-cycle","cancel","context","halt","reset","newer"))composedCold(result,scenario);
    if(args.length>0 && args[0].equals("--cold-only")){System.out.println("PASS composed cold TTS admission, expiry, cancellation, context and generation");return;}
    for(String owner:List.of("pregrant","native","focus","web"))for(int result:List.of(-1,0))for(boolean context:List.of(false,true)){matrix(owner,result,context,false,false);matrix(owner,result,context,true,false);matrix(owner,result,context,true,true);}
    for(String owner:List.of("pregrant","native","focus","web"))for(int result:List.of(-1,0)){staleAndHalt(owner,result,false);staleAndHalt(owner,result,true);}
    reordered();newerResult();
    for(int result:List.of(-1,0))for(boolean context:List.of(false,true)){paused(result,context);webFollow(result,context,false,true);}for(int result:List.of(-1,0))webFollow(result,false,true,false);
    System.out.println("PASS permission callbacks: four owners, both results/contexts, proxy idle/busy/expiry, pause/resume and synthetic WebView follow-up; composed real-host cold/ready TTS admission");
  }
}
