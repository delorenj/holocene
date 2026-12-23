import java.util.*;
import java.util.concurrent.*;
import kotlin.Unit;
import sh.delo.holocene.auto.*;

/** Actual compiled Activity and WheelSession against in-process framework/output fakes. */
public class Holoc145NavigationProbe {
  static void put(Object o,String n,Object v)throws Exception { ReviewBoundaryProbe.put(o,n,v); }
  static Object get(Object o,String n)throws Exception { return ReviewBoundaryProbe.get(o,n); }
  static Object call(Object o,String n,Class<?>[] types,Object... args)throws Exception { return ReviewBoundaryProbe.invoke(o,n,types,args); }
  static void check(boolean ok,String what) { if(!ok) throw new AssertionError(what); }
  static void complete(SpeechHost v)throws Exception {
    Utterance current=v.getArbiter().getCurrent();check(current!=null,"missing speech to complete");
    Map<?,?> callbacks=(Map<?,?>)get(v,"heardCallbacks");
    kotlin.jvm.functions.Function0<?> heard=(kotlin.jvm.functions.Function0<?>)callbacks.remove(current.getId());
    if(heard!=null)heard.invoke();v.getArbiter().finished(current.getId(),"");
    android.os.SystemClock.now+=1000;v.getArbiter().tick();
  }
  public static void main(String[] args)throws Exception {
    android.os.SystemClock.now=20000;
    List<Utterance> starts=new ArrayList<>(); SpeechHost voice=ReviewBoundaryProbe.voice();
    SpeechArbiter.Output output=(SpeechArbiter.Output)java.lang.reflect.Proxy.newProxyInstance(Holoc145NavigationProbe.class.getClassLoader(),new Class[]{SpeechArbiter.Output.class},(p,m,a)->{if(m.getName().equals("play"))starts.add((Utterance)a[0]);return null;});
    put(voice,"arbiter",new SpeechArbiter(()->android.os.SystemClock.now,output,()->android.os.SystemClock.now));
    AgentPadHost pad=ReviewBoundaryProbe.readyPad(voice); MainActivity activity=ReviewBoundaryProbe.activity(voice,pad);
    put(activity,"showingPad",true);put(activity,"tab",PadTab.PAD);put(activity,"resumed",true);put(activity,"hostUx",HostUx.Companion.getUNKNOWN());
    DriveControls controls=(DriveControls)get(activity,"controls");controls.setActive(true);
    KeyInspector inspector=(KeyInspector)ReviewBoundaryProbe.alloc(KeyInspector.class);put(inspector,"buffer",new KeyLogBuffer(200));
    ExecutorService io=(ExecutorService)java.lang.reflect.Proxy.newProxyInstance(Holoc145NavigationProbe.class.getClassLoader(),new Class[]{ExecutorService.class},(p,m,a)->null);
    put(inspector,"io",io);put(activity,"inspector",inspector);
    voice.setOnArbiterDecision(d->{try{call(activity,"onMicrophoneSpeechDecision",new Class[]{SpeechDecision.class},d);}catch(Exception e){throw new RuntimeException(e);}return Unit.INSTANCE;});
    WheelSession wheel=new WheelSession(activity,(code,action,repeat,event)->{try{return (boolean)call(activity,"sessionKey",new Class[]{int.class,int.class,int.class,android.view.KeyEvent.class},code,action,repeat,event);}catch(Exception e){throw new RuntimeException(e);}},(name,code)->{try{call(activity,"sessionCallback",new Class[]{String.class,Integer.class},name,code);}catch(Exception e){throw new RuntimeException(e);}return Unit.INSTANCE;});
    wheel.acquire();android.media.session.MediaSession.Callback cb=android.media.session.MediaSession.latest.callback;
    call(activity,"offerDrivingNavigation",new Class[]{});
    check(voice.getArbiter().getCurrent()!=null && ReviewBoundaryProbe.text(voice.getArbiter().getCurrent()).contains("MEDIA_NEXT"),"missing mapping-aware cue");
    complete(voice);check((boolean)get(activity,"navigationOfferHeard"),"offer not admitted after heard");
    cb.onSkipToNext();check((boolean)get(activity,"navigationOfferSelected"),"callback next not routed into offer");
    android.os.SystemClock.now+=500;cb.onSkipToPrevious();check(!((SpokenActions)get(activity,"spokenActions")).getOpen(),"confirm before heard opened menu");
    complete(voice);android.os.SystemClock.now+=500;cb.onSkipToPrevious();
    SpokenActions menu=(SpokenActions)get(activity,"spokenActions");check(menu.getOpen() && menu.getSelected().getId().equals("tab:PAD"),"actual callback did not open native menu");
    complete(voice);android.os.SystemClock.now+=500;cb.onSkipToNext();
    check(menu.getSelected().getId().equals("tab:WINGMAN"),"callback did not select Wingman");
    android.os.SystemClock.now+=500;cb.onSkipToPrevious();check(get(activity,"tab")==PadTab.PAD,"unheard menu selection confirmed");
    complete(voice);android.os.SystemClock.now+=500;
    // Stop at the real selected item: showView needs Android's view/WebView construction, which this probe does not fake.
    check(!controls.locked(android.os.SystemClock.now),"navigation armed recording");
    check(menu.getSelected().getId().equals("tab:WINGMAN"),"selected target changed");
    wheel.release();
    System.out.println("PASS real WheelSession callbacks -> Activity -> heard-gated offer/native menu; no recording; Wingman selected, not executed (view fixture absent)");
  }
}
