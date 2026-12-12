import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import type { EnrollmentIssuer, EnrollmentRegistry } from "./auto-enrollment-store.js";

/** Execute bounded children without exposing stdin, stdout, stderr or exceptions to logs. */
function child(program: string, args: string[], input: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(program, args, { stdio: ["pipe", "ignore", "ignore"], env: { PATH: "/usr/bin:/bin", HOME: homedir() } });
    const timeout = setTimeout(() => p.kill("SIGKILL"), 10000);
    p.on("error", () => { clearTimeout(timeout); reject(new Error("adapter failed")); });
    p.on("close", code => { clearTimeout(timeout); code === 0 ? resolve() : reject(new Error("adapter failed")); });
    p.stdin.on("error", () => {}); p.stdin.end(input);
  });
}

/** Runs the actual HOLOC-104 module. Missing/unlanded module or registry is denial. */
export function pythonRegistry(modulePath: string, registryPath: string): EnrollmentRegistry {
  return {
    async ready() {
      const script = "import importlib.util,inspect,sys\ns=importlib.util.spec_from_file_location('device_registry',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\nassert 'expected_digest' in inspect.signature(m.put_device).parameters\nassert callable(getattr(m,'revoke_matching',None))";
      await child("/usr/bin/python3", ["-I", "-B", "-c", script, modulePath], "");
    },
    async enroll(id, reference, expectedDigest) {
      const script = "import importlib.util,json,sys\ns=importlib.util.spec_from_file_location('device_registry',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\nr=json.load(sys.stdin);m.put_device(sys.argv[2],r['id'],r['ref'],expected_digest=r['digest'])";
      await child("/usr/bin/python3", ["-I", "-B", "-c", script, modulePath, registryPath], JSON.stringify({ id, ref: reference, digest: expectedDigest }));
    },
    async revokeMatching(id, reference) {
      const script = "import importlib.util,json,sys\ns=importlib.util.spec_from_file_location('device_registry',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\nr=json.load(sys.stdin);m.revoke_matching(sys.argv[2],r['id'],r['ref'])";
      await child("/usr/bin/python3", ["-I", "-B", "-c", script, modulePath, registryPath], JSON.stringify({ id, ref: reference }));
    },
  };
}

/** Production source adapter: sole-mode router via a memfd config, never command-line secret. */
export function routerIssuer(): EnrollmentIssuer {
  return { async issue(id) {
    if (!/^auto-[a-f0-9]{32}$/.test(id)) throw new Error("invalid install");
    const secret = randomBytes(32).toString("base64url");
    const title = `Holocene Auto ${id}`;
    const template = { title, category: "API_CREDENTIAL", vault: { name: "DeLoSecrets" }, fields: [{ id: "credential", label: "credential", type: "CONCEALED", value: secret }] };
    // Python uses an inherited memfd for router config. Raw credential goes only via stdin.
    const script = `import json,os,subprocess,sys\np=os.environ.get('OP_ROUTER_CONFIG') or os.path.expanduser('~/.config/op/router.json')\nwith open(p,'rb') as f: raw=f.read(65537)\nif len(raw)>65536: raise ValueError()\nc=json.loads(raw);c['mode']='sole'\nfd=os.memfd_create('holocene-router-config',0);os.write(fd,json.dumps(c).encode())\nenv=dict(os.environ);env.pop('OP_ROUTER_BYPASS',None);env.pop('OP_ROUTER_REENTRY',None);env['OP_ROUTER_CONFIG']='/proc/self/fd/'+str(fd);env['OP_ROUTER_BOOT_WINDOW']='0';env['OP_CACHE']='off'\nr=subprocess.run(['/usr/bin/python3','-IS',os.path.expanduser('~/.config/zshyzsh/bin/op-router'),'__wrap','/bin/false','--','item','create','-'],input=sys.stdin.buffer.read(8193),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,env=env,pass_fds=(fd,),timeout=8)\nsys.exit(r.returncode)`;
    await child("/usr/bin/python3", ["-I", "-c", script], JSON.stringify(template));
    return { secret, reference: `op://DeLoSecrets/${title}/credential` };
  } };
}

export const defaultRegistryModule = join(homedir(), "code/33GOD/holocene/services/inbox-watcher/device_registry.py");
