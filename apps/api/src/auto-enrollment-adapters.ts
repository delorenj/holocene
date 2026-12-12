import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import type { EnrollmentIssuer, EnrollmentRegistry } from "./auto-enrollment-store.js";
import { EnrollmentError } from "./auto-enrollment-store.js";
import type { EnrollmentFence } from "./auto-enrollment-fence.js";

/** An explicit isolated HOME is useful for loopback fixtures. Never inherit secrets
 * or router overrides from the API environment. Production uses the installed HOME.
 */
export type EnrollmentAdapterOptions = { home?: string; timeoutMs?: number };
/** Only fixed, tiny protocol output is accepted. Never expose stderr or exceptions. */
function child(args: string[], input: string, options: EnrollmentAdapterOptions, fence?: EnrollmentFence): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn("/usr/bin/python3", args, {
      detached: true,
      stdio: ["pipe", "pipe", "ignore", ...(fence ? [fence.fd] : [])],
      env: { PATH: "/usr/bin:/bin", HOME: options.home ?? homedir() },
    });
    const kill = () => { if (p.pid) { try { process.kill(-p.pid, "SIGKILL"); } catch { /* already exited */ } } };
    let output = ""; let failed = false;
    const timeout = setTimeout(() => { failed = true; kill(); }, options.timeoutMs ?? 10000);
    p.stdout!.on("data", (data: Buffer) => {
      output += data.toString("utf8");
      if (output.length > 128) { failed = true; kill(); }
    });
    p.on("error", () => { clearTimeout(timeout); reject(new Error("adapter failed")); });
    p.on("close", code => { clearTimeout(timeout); code === 0 && !failed ? resolve(output.trim()) : reject(new Error("adapter failed")); });
    p.stdin!.on("error", () => {}); p.stdin!.end(input);
  });
}

/** Runs the actual HOLOC-104 module. Missing/unlanded module or registry is denial. */
export function pythonRegistry(modulePath: string, registryPath: string, options: EnrollmentAdapterOptions = {}): EnrollmentRegistry {
  const load = "import importlib.util,json,sys,os\ns=importlib.util.spec_from_file_location('device_registry',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\n";
  return {
    async ready() {
      const script = load + "import inspect\nassert 'expected_digest' in inspect.signature(m.put_device).parameters\nassert callable(getattr(m,'revoke_matching',None))\nm.read_registry(sys.argv[2])";
      // The shared registry must be explicitly provisioned before activation.
      // Missing storage is not evidence of absence; never issue against it.
      await child(["-I", "-B", "-c", script, modulePath, registryPath], "", options);
    },
    async enroll(id, reference, expectedDigest, fence) {
      if (!fence) throw new Error("missing effect fence");
      const script = load + "r=json.load(sys.stdin);m.put_device(sys.argv[2],r['id'],r['ref'],expected_digest=r['digest'])";
      await child(["-I", "-B", "-c", script, modulePath, registryPath], JSON.stringify({ id, ref: reference, digest: expectedDigest }), options, fence);
    },
    async revokeMatching(id, reference, fence) {
      if (!fence) throw new Error("missing effect fence");
      // False is NOT success. Consult the owner's parser to distinguish absence
      // from conflict. HOLOC-105's fence excludes every publisher of this request;
      // other registry consumers may revoke, but must not mint auto-<request> IDs.
      const script = load + `r=json.load(sys.stdin)
revoked=m.revoke_matching(sys.argv[2],r['id'],r['ref'])
if revoked is True:
    print('revoked')
else:
    data=m.read_registry(sys.argv[2])
    if r['id'] in data['devices']:
        print('conflict')
    else:
        print('absent')
`;
      const result = await child(["-I", "-B", "-c", script, modulePath, registryPath], JSON.stringify({ id, ref: reference }), options, fence);
      if (result === "conflict") throw new EnrollmentError(409, "recovery_conflict");
      if (result !== "revoked" && result !== "absent") throw new Error("unconfirmed recovery");
      return result;
    },
  };
}

/** Production source adapter: sole-mode router via a memfd config, never command-line secret. */
export function routerIssuer(options: EnrollmentAdapterOptions = {}): EnrollmentIssuer {
  return { async issue(id, fence) {
    if (!fence) throw new Error("missing effect fence");
    if (!/^auto-[a-f0-9]{32}$/.test(id)) throw new Error("invalid install");
    const secret = randomBytes(32).toString("base64url");
    const title = `Holocene Auto ${id}`;
    const template = { title, category: "API_CREDENTIAL", vault: { name: "DeLoSecrets" }, fields: [{ id: "credential", label: "credential", type: "CONCEALED", value: secret }] };
    // Python uses an inherited memfd for router config. Raw credential goes only via stdin.
    const script = `import json,os,subprocess,sys\np=os.path.expanduser('~/.config/op/router.json')\nwith open(p,'rb') as f: raw=f.read(65537)\nif len(raw)>65536: raise ValueError()\nc=json.loads(raw);c['mode']='sole'\nfd=os.memfd_create('holocene-router-config',0);os.write(fd,json.dumps(c).encode())\nenv=dict(os.environ);env['OP_ROUTER_CONFIG']='/proc/self/fd/'+str(fd);env['OP_ROUTER_BOOT_WINDOW']='0';env['OP_CACHE']='off'\nr=subprocess.run(['/usr/bin/python3','-IS',os.path.expanduser('~/.config/zshyzsh/bin/op-router'),'__wrap','/bin/false','--','item','create','-'],input=sys.stdin.buffer.read(8193),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,env=env,pass_fds=(3,fd),timeout=8)\nsys.exit(r.returncode)`;
    await child(["-I", "-c", script], JSON.stringify(template), options, fence);
    return { secret, reference: `op://DeLoSecrets/${title}/credential` };
  } };
}

export const defaultRegistryModule = join(homedir(), "code/33GOD/holocene/services/inbox-watcher/device_registry.py");
