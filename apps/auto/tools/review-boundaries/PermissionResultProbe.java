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
    MainActivity a=(MainActivity)ReviewBoundaryProbe.alloc(MainActivity.class); a.ui=new ArrayList<>(); a.permission=-1;
    put(a,"voice",voice); put(a,"main",new android.os.Handler()); put(a,"pad",pad); put(a,"microphoneConsent",get(pad,"microphoneConsent")); put(a,"hostUx",HostUx.Companion.getPARKED());
    put(a,"session",new DiagnosticSession()); put(a,"controls",new DriveControls()); put(a,"spokenActions",new SpokenActions()); put(a,"tab",PadTab.DIAGNOSTICS); put(a,"lastWheelAt",0L);
    ReviewBoundaryProbe.preferences(a,new HashMap<>()); if(context) put(a,"carHost",ReviewBoundaryProbe.alloc(CarHost.class));
    DriveFeedback f=(DriveFeedback)ReviewBoundaryProbe.alloc(DriveFeedback.class); ReviewBoundaryProbe.feedbackWith(f,voice,new android.speech.tts.TextToSpeech(),new android.os.Handler()); put(f,"ready",ready);
    put(pad,"activity",a); put(pad,"onMicrophoneResult",(kotlin.jvm.functions.Function1<String,Unit>)text->{try{call(a,"speakMicrophoneResult",new Class[]{String.class},text);}catch(Exception e){throw new RuntimeException(e);}return Unit.INSTANCE;});
    pad.setOnPadEvent(ev->{try{call(a,"onPadEvent",new Class[]{PadEvent.class},ev);}catch(Exception e){throw new RuntimeException(e);}return Unit.INSTANCE;});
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
  static void matrix(String owner,int result,boolean context,boolean ready,boolean busy)throws Exception {
    android.os.SystemClock.now=100000; List<Utterance> starts=new ArrayList<>(); SpeechHost voice=ReviewBoundaryProbe.observedVoice(starts,new ArrayList<>()); AgentPadHost pad=ReviewBoundaryProbe.readyPad(voice); MainActivity a=setup(voice,pad,context,ready);
    int code=start(owner,a,pad); check(a.requests==1&&a.requestCode==code,"request "+owner);
    if(owner.equals("pregrant")){voice.dropFeedback();starts.clear();android.os.SystemClock.now+=1000;voice.getArbiter().tick();}
    if(busy) voice.getArbiter().offer(new Utterance("reply",SpeechKind.REPLY,List.of(new SpeechPart.Say("reply"))));
    int before=starts.size();a.permission=result;a.onRequestPermissionsResult(code,new String[]{"android.permission.RECORD_AUDIO"},new int[]{result});
    int expected=(!context&&ready&&!busy)?1:0;check(starts.size()-before==expected,"answer "+owner+" "+result+" "+context+" ready="+ready+" busy="+busy);
    check(voice.getArbiter().getQueued().isEmpty(),"result queued "+owner); int after=starts.size();finish(voice);check(starts.size()==after,"late result "+owner);
  }
  static void paused(int result,boolean context)throws Exception {
    android.os.SystemClock.now=100000;List<Utterance> starts=new ArrayList<>();SpeechHost v=ReviewBoundaryProbe.observedVoice(starts,new ArrayList<>());AgentPadHost p=ReviewBoundaryProbe.readyPad(v);MainActivity a=setup(v,p,context,true);
    put(a,"showingPad",true);put(a,"tab",PadTab.PAD);put(a,"resumed",true);put(a,"timers",new android.os.Handler());KeyInspector inspector=(KeyInspector)ReviewBoundaryProbe.alloc(KeyInspector.class);put(inspector,"buffer",new KeyLogBuffer(200));put(inspector,"main",new android.os.Handler());put(a,"inspector",inspector);
    start("native",a,p);call(a,"onPause",new Class[]{});a.permission=result;a.onRequestPermissionsResult(3,new String[]{"android.permission.RECORD_AUDIO"},new int[]{result});int count=starts.size();call(a,"onResume",new Class[]{});finish(v);check(starts.size()==count,"pause replay");check(ReviewBoundaryProbe.scripts(p).toString().contains(result==0?"permission_granted_retry":"permission_denied"),"resume status missing");
  }
  static void webFollow(int result,boolean initial,boolean changed,boolean busy)throws Exception {
    android.os.SystemClock.now=100000;List<Utterance> starts=new ArrayList<>();SpeechHost v=ReviewBoundaryProbe.observedVoice(starts,new ArrayList<>());AgentPadHost p=ReviewBoundaryProbe.readyPad(v);MainActivity a=setup(v,p,initial,true);android.webkit.PermissionRequest req=new android.webkit.PermissionRequest();call(p,"requestWebAudio",new Class[]{android.webkit.PermissionRequest.class},req);a.permission=result;a.onRequestPermissionsResult(2,new String[]{"android.permission.RECORD_AUDIO"},new int[]{result});check(req.denied&&!req.granted,"web outcome changed");
    if(changed){finish(v);put(a,"carHost",ReviewBoundaryProbe.alloc(CarHost.class));}
    if(busy && v.getArbiter().getCurrent()==null)v.getArbiter().offer(new Utterance("reply",SpeechKind.REPLY,List.of(new SpeechPart.Say("reply"))));
    DriveControls controls=(DriveControls)get(a,"controls");controls.setActive(true);controls.onCommand(Keys.ENTER,android.os.SystemClock.now);check(controls.locked(android.os.SystemClock.now+1),"test lock missing");
    int count=starts.size();Object page=get(p,"web");String nonce=(String)get(p,"digestPageNonce");call(p,"deliverPadEvent",new Class[]{PadEvent.class,android.webkit.WebView.class,String.class},new PadEvent("failed","","","NotAllowedError"),page,nonce);
    check(!controls.locked(android.os.SystemClock.now+1),"followup did not release lock");
    if(initial||changed) check(starts.stream().skip(count).anyMatch(u->u.getParts().stream().anyMatch(x->x instanceof SpeechPart.Tone)) || v.getArbiter().getQueued().stream().anyMatch(u->u.getParts().stream().anyMatch(x->x instanceof SpeechPart.Tone)),"error tone missing");
    for(Utterance u:v.getArbiter().getQueued())check(ReviewBoundaryProbe.text(u).isEmpty(),"followup queued speech");
    for(int i=count;i<starts.size();i++)check(ReviewBoundaryProbe.text(starts.get(i)).isEmpty(),"followup spoke");
    finish(v);finish(v);for(int i=count;i<starts.size();i++)check(ReviewBoundaryProbe.text(starts.get(i)).isEmpty(),"late followup speech");
    put(a,"carHost",ReviewBoundaryProbe.alloc(CarHost.class));call(p,"deliverPadEvent",new Class[]{PadEvent.class,android.webkit.WebView.class,String.class},new PadEvent("failed","","","NotAllowedError"),page,nonce);finish(v);check(starts.stream().anyMatch(u->ReviewBoundaryProbe.text(u).contains("Microphone unavailable")),"later unrelated failure suppressed");
  }
  public static void main(String[] args)throws Exception {
    for(String owner:List.of("pregrant","native","focus","web"))for(int result:List.of(-1,0))for(boolean context:List.of(false,true)){matrix(owner,result,context,true,false);matrix(owner,result,context,false,false);matrix(owner,result,context,true,true);}
    for(int result:List.of(-1,0))for(boolean context:List.of(false,true)){paused(result,context);webFollow(result,context,false,true);}for(int result:List.of(-1,0))webFollow(result,false,true,false);
    System.out.println("PASS actual permission callbacks: four owners, both results/contexts, busy/cold, pause/resume and WebView follow-up");
  }
}
