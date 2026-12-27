import sh.delo.holocene.auto.*;
import java.lang.reflect.*;
import java.util.*;

/** Actual SpeechHost entrypoints with production native controller/path/arbiter and fake backend. */
public class GovernedHostProbe {
  static Object call(Object o,String n,Class<?>[] t,Object...a)throws Exception {var m=o.getClass().getDeclaredMethod(n,t);m.setAccessible(true);return m.invoke(o,a);}
  static Object get(Object o,String n)throws Exception {var f=o.getClass().getDeclaredField(n);f.setAccessible(true);return f.get(o);}
  static void put(Object o,String n,Object v)throws Exception {var f=o.getClass().getDeclaredField(n);f.setAccessible(true);f.set(o,v);}
  static void check(boolean c,String m){if(!c)throw new AssertionError(m);}
  static final class Fixture {
    final Object test, world; final SpeechHost host; final AudioGeneration g;
    Fixture() throws Exception {
      var tc=Class.forName("sh.delo.holocene.auto.GovernedReplyAttemptsTest");test=tc.getConstructor().newInstance();
      var wc=Class.forName("sh.delo.holocene.auto.GovernedReplyAttemptsTest$World");var ctor=wc.getDeclaredConstructor(tc);ctor.setAccessible(true);world=ctor.newInstance(test);
      g=(AudioGeneration)call(test,"gen",new Class[]{String.class},"g1");
      host=new SpeechHost(new android.content.Context(),null);
      put(host,"governedAttempts",call(world,"getOwner",new Class[]{}));put(host,"arbiter",call(world,"getArbiter",new Class[]{}));put(host,"audio",call(world,"getPath",new Class[]{}));
    }
    String offer(String req)throws Exception{return (String)call(world,"offer",new Class[]{String.class,String.class,AudioGeneration.class},"page",req,g);}
    void settle()throws Exception{call(world,"settle",new Class[]{});} void advance()throws Exception{call(world,"advance",new Class[]{});}
    String phases(String id)throws Exception{return call(world,"phases",new Class[]{String.class},id).toString();}
    void source(String value)throws Exception{Object s=call(world,"getSource",new Class[]{});call(s,"setRaw",new Class[]{String.class},value);}
    void laneOne()throws Exception{call(call(world,"getLane",new Class[]{}),"one",new Class[]{});}
    Object clip(int n)throws Exception{return ((List<?>)call(call(world,"getBackend",new Class[]{}),"getClips",new Class[]{})).get(n);}
    void complete(Object clip)throws Exception{call(clip,"complete",new Class[]{});}
    void current(String id)throws Exception{check(host.getArbiter().getCurrent()!=null&&host.getArbiter().getCurrent().getId().equals(id),"unexpected current "+host.getArbiter().getCurrent());}
  }
  static void stop(boolean grant)throws Exception {
    Fixture f=new Fixture(); if(!grant)f.source(null);
    String old=f.offer("same"); f.laneOne(); // result produced, not delivered
    f.host.stopReply(null); check(f.phases(old).equals("[reserved, cancelled]"),"no terminal "+f.phases(old));
    if(!grant)f.source((String)call(f.test,"snapshot",new Class[]{int.class,String.class},1,"g1"));
    String next=f.offer("same");check(!old.equals(next),"retry reused handle"); f.settle();f.current(next);
    check(f.phases(old).equals("[reserved, cancelled]"),"late result changed old");
    f.complete(f.clip(0));f.settle();check(f.phases(next).equals("[reserved, started, ended]"),"retry outcome "+f.phases(next));
  }
  static void recording()throws Exception {
    Fixture f=new Fixture();String active=f.offer("active");f.settle();Object old=f.clip(0);
    String queued=f.offer("queued");f.settle();String pending=f.offer("pending");f.laneOne();
    f.host.recordingStarted();f.settle();
    check(f.phases(active).equals("[reserved, started, cancelled]"),"active "+f.phases(active));
    check(f.phases(queued).equals("[reserved, cancelled]"),"queued "+f.phases(queued));
    check(f.phases(pending).equals("[reserved, cancelled]"),"pending "+f.phases(pending));
    f.host.recordingEnded();f.advance();String successor=f.offer("active");f.settle();f.current(successor);
    f.complete(old);f.settle();f.current(successor);f.complete(f.clip(1));f.settle();
    check(f.phases(successor).equals("[reserved, started, ended]"),"successor "+f.phases(successor));
  }
  static void summary()throws Exception {
    android.os.SystemClock.now=1000;
    Class<?> c=Class.forName("sh.delo.holocene.auto.SummaryHostFixture");
    var ctor=c.getDeclaredConstructor(android.content.Context.class);ctor.setAccessible(true);
    Object fixture=ctor.newInstance(new android.content.Context());
    System.out.println("PASS "+call(fixture,"verify",new Class[]{}));
  }
  static void summaryBridge()throws Exception {
    android.os.SystemClock.now=30000;
    Class<?> c=Class.forName("sh.delo.holocene.auto.SummaryHostFixture");var ctor=c.getDeclaredConstructor(android.content.Context.class);ctor.setAccessible(true);
    Object fixture=ctor.newInstance(new android.content.Context());SpeechHost host=(SpeechHost)call(fixture,"getHost",new Class[]{});
    AgentPadHost pad=ReviewBoundaryProbe.readyPad(host);Object bridge=ReviewBoundaryProbe.bridge(pad);
    var callback=AgentPadHost.class.getDeclaredMethod("_init_$lambda$23",AgentPadHost.class,String.class,String.class,String.class,String.class);callback.setAccessible(true);
    put(host,"onGovernedSummaryPhase",(kotlin.jvm.functions.Function4<String,String,String,String,kotlin.Unit>)(page,request,handle,phase)->{try{callback.invoke(null,pad,page,request,handle,phase);}catch(Exception e){throw new RuntimeException(e);}return kotlin.Unit.INSTANCE;});
    ReviewBoundaryProbe.invoke(pad,"pushHost",new Class[]{});
    var web=(android.webkit.WebView)get(pad,"web");
    String oldInstall=web.scripts.stream().filter(s->s.contains("window.__hnDigestNonce=")).findFirst().orElseThrow();
    String bytes=(String)call(fixture,"encoded",new Class[]{}), metadata=(String)call(fixture,"metadata",new Class[]{});
    Class<?>[] offer={String.class,String.class,String.class,String.class,String.class};
    call(bridge,"offerGovernedSummary",offer,"request",bytes,"ogg",metadata,"fixture-page");call(fixture,"settle",new Class[]{});
    check((int)call(fixture,"count",new Class[]{})==1,"bridge did not reach actual host summary");
    String script=web.scripts.stream().filter(s->s.contains("__hnGovernedSummary")&&s.contains("reserved")).findFirst().orElseThrow();
    check(script.contains("window.__hnDigestNonce===\"fixture-page\"")&&!script.contains("private-summary-fixture")&&!script.contains("summary/private.ogg")&&!script.contains(bytes),"unsafe lifecycle callback: "+script);
    String original="global.window={HoloceneNative:{isDigestPageCurrent:p=>p===process.argv[1]},hits:[],__hnGovernedSummary:function(r,h,p){window.hits.push(p)}};eval(process.argv[2]);eval(process.argv[3]);if(window.hits.join()!=='reserved')process.exit(9)";
    Process originalNode=new ProcessBuilder("node","-e",original,"fixture-page",oldInstall,script).inheritIO().start();
    check(originalNode.waitFor()==0 && (boolean)call(bridge,"isDigestPageCurrent",new Class[]{String.class},"fixture-page"),"original document callback did not arrive");
    // The actual callback script is held by the fake WebView until after its page is replaced.
    ReviewBoundaryProbe.invoke(pad,"pageStarted",new Class[]{android.webkit.WebView.class},web);String nonce=(String)get(pad,"digestPageNonce");
    check(!nonce.equals("fixture-page")&&script.contains("===\"fixture-page\""),"old callback lacks evaluation-time document fence");
    ReviewBoundaryProbe.invoke(pad,"pushHost",new Class[]{});
    String newInstall=web.scripts.stream().filter(s->s.contains("window.__hnDigestNonce=")&&s.contains(nonce)).findFirst().orElseThrow();
    check(!(boolean)call(bridge,"isDigestPageCurrent",new Class[]{String.class},"fixture-page") &&
      (boolean)call(bridge,"isDigestPageCurrent",new Class[]{String.class},nonce),"native page fence not rotated");
    String js="global.window={HoloceneNative:{isDigestPageCurrent:p=>p===process.argv[1]},hits:[],__hnGovernedSummary:function(r,h,p){window.hits.push(p)}};eval(process.argv[2]);eval(process.argv[3]);eval(process.argv[4]);if(window.__hnDigestNonce!==process.argv[1]||window.hits.length)process.exit(9)";
    Process node=new ProcessBuilder("node","-e",js,nonce,newInstall,oldInstall,script).inheritIO().start();
    check(node.waitFor()==0,"delayed old install then old callback crossed native fence");
    call(fixture,"allow",new Class[]{});android.os.SystemClock.now+=1000;
    call(bridge,"offerGovernedSummary",offer,"request",bytes,"ogg",metadata,nonce);call(fixture,"settle",new Class[]{});
    check((int)call(fixture,"count",new Class[]{})==2,"replacement not admitted");
    int before=web.scripts.size();callback.invoke(null,pad,"fixture-page","request","old-handle","ended");
    check(web.scripts.size()==before,"stale callback delivered into new page");
    call(bridge,"cancelGovernedSummary",new Class[]{String.class,String.class},"old-handle","fixture-page");call(fixture,"complete",new Class[]{int.class},0);
    check(host.getArbiter().getCurrent()!=null,"old cancel/completion altered replacement");
    call(fixture,"complete",new Class[]{int.class},1);
    String newEnded=web.scripts.stream().filter(s->s.contains("__hnGovernedSummary")&&s.contains(nonce)&&s.contains("ended")).findFirst().orElseThrow();
    String positive="global.window={HoloceneNative:{isDigestPageCurrent:p=>p===process.argv[1]},hits:[],__hnGovernedSummary:function(r,h,p){window.hits.push(p)}};eval(process.argv[2]);eval(process.argv[3]);if(window.hits.join()!=='ended')process.exit(9)";
    node=new ProcessBuilder("node","-e",positive,nonce,newInstall,newEnded).inheritIO().start();
    check(node.waitFor()==0,"new document callback did not arrive");
    check(web.scripts.stream().noneMatch(s->s.contains("private-summary-fixture")||s.contains("summary/private.ogg")||s.contains(bytes)),"content leaked to callback scripts");
    check(android.util.Log.lines.stream().noneMatch(s->s.contains("private-summary-fixture")||s.contains("summary/private.ogg")||s.contains(bytes)),"content leaked to diagnostics");
    System.out.println("PASS actual NativeBridge -> SpeechHost Summary and delayed callback nonce across live document replacement (stub WebView)");
  }
  static void summaryFocus()throws Exception {
    android.os.SystemClock.now=40000;
    Class<?> c=Class.forName("sh.delo.holocene.auto.SummaryHostFixture");var ctor=c.getDeclaredConstructor(android.content.Context.class);ctor.setAccessible(true);
    Object fixture=ctor.newInstance(new android.content.Context());SpeechHost host=(SpeechHost)call(fixture,"getHost",new Class[]{});
    AgentPadHost pad=ReviewBoundaryProbe.readyPad(host);Object bridge=ReviewBoundaryProbe.bridge(pad);
    var callback=AgentPadHost.class.getDeclaredMethod("_init_$lambda$23",AgentPadHost.class,String.class,String.class,String.class,String.class);callback.setAccessible(true);
    put(host,"onGovernedSummaryPhase",(kotlin.jvm.functions.Function4<String,String,String,String,kotlin.Unit>)(p,r,h,s)->{try{callback.invoke(null,pad,p,r,h,s);}catch(Exception e){throw new RuntimeException(e);}return kotlin.Unit.INSTANCE;});
    String bytes=(String)call(fixture,"encoded",new Class[]{}), metadata=(String)call(fixture,"metadata",new Class[]{});
    Class<?>[] offer={String.class,String.class,String.class,String.class,String.class};
    call(bridge,"offerGovernedSummary",offer,"old",bytes,"ogg",metadata,"fixture-page");call(fixture,"settle",new Class[]{});
    var web=(android.webkit.WebView)get(pad,"web");String old=host.getArbiter().getCurrent().getId();
    kotlin.jvm.functions.Function1<Integer,kotlin.Unit> focus=(kotlin.jvm.functions.Function1<Integer,kotlin.Unit>)call(fixture,"focusCallback",new Class[]{});
    focus.invoke(-2);call(fixture,"settle",new Class[]{});
    check(host.getArbiter().getCurrent()==null&&web.scripts.stream().anyMatch(s->s.contains(old)&&s.contains("unavailable")),"focus loss failed to terminalize old attempt");
    check((int)call(fixture,"releases",new Class[]{int.class},0)==1,"old handle not released");
    call(bridge,"offerGovernedSummary",offer,"next",bytes,"ogg",metadata,"fixture-page");call(fixture,"settle",new Class[]{});
    android.os.SystemClock.now+=1000;call(fixture,"advance",new Class[]{});
    check(host.getArbiter().getCurrent()!=null,"successor did not start");String next=host.getArbiter().getCurrent().getId();
    focus.invoke(1);call(fixture,"prepared",new Class[]{int.class},0);call(fixture,"complete",new Class[]{int.class},0);
    call(bridge,"cancelGovernedSummary",new Class[]{String.class,String.class},old,"fixture-page");
    check(host.getArbiter().getCurrent()!=null&&host.getArbiter().getCurrent().getId().equals(next)&&(int)call(fixture,"starts",new Class[]{int.class},0)==1,"stale focus/clip/cancel changed successor");
    call(fixture,"complete",new Class[]{int.class},1);
    check(web.scripts.stream().anyMatch(s->s.contains(next)&&s.contains("ended")),"successor did not end independently");
    System.out.println("PASS actual bridge/host leased Summary transient focus retires old and successor ends despite stale callbacks");
  }
  public static void main(String[] args)throws Exception {stop(true);stop(false);recording();summary();summaryBridge();summaryFocus();System.out.println("PASS real SpeechHost stop-all grant/denial retry and recording active/queued/pending isolation (stub framework)");}
}
