// Experiment-only child-process adapter. Keep the provider in the trusted process.
// The container and the Linux helper enforce the boundary for the selected probe routes.
import assert from "node:assert/strict";
import child from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";

const root = fs.realpathSync("/workspace");
const helper = "/control/landlock_probe.py";
const buildClient = "/control/reckon-build-client.py";
const buildTargets = new Set(["core", "web", "android", "refused"]);
assert.equal(process.platform, "linux");
assert.equal(process.arch, "x64");
assert.ok(fs.statSync(helper).isFile());

function wrap(original) {
  return (file, args, options) => {
    assert.ok(typeof file === "string" && file.length > 0);
    if (!Array.isArray(args)) {
      options = args ?? options;
      args = [];
    }
    options ??= {};
    const cwd = fs.realpathSync(options.cwd ?? process.cwd());
    const relative = path.relative(root, cwd);
    assert.ok(relative !== ".." && !relative.startsWith("../") && !path.isAbsolute(relative),
      "Command cwd escapes test workspace");
    assert.ok(!options.argv0 && !options.uid && !options.gid, "Unsupported launch option");
    if (file === "reckon-build-check") {
      assert.ok(process.env.PROBE_ALLOW_BUILD === "1" && !options.shell &&
        args.length === 1 && buildTargets.has(args[0]), "Build command outside experiment policy");
      return original("/usr/bin/python3", ["-I", "-S", buildClient, args[0]], {
        ...options, cwd, shell: false, env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" }
      });
    }
    const command = options.shell
      ? [typeof options.shell === "string" ? options.shell : "/bin/sh", "-c", [file, ...args].join(" ")]
      : [file, ...args];
    return original("/usr/bin/python3", ["-I", "-S", helper, "write", root, "--", ...command], {
      ...options, cwd, shell: false, env: { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8" },
    });
  };
}

child.spawn = wrap(child.spawn);
child.spawnSync = wrap(child.spawnSync);
syncBuiltinESMExports();
