import { describe, it, expect } from "vitest";
import ts from "typescript";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import {
  BoxGeometry,
  Mesh,
  MeshBasicMaterial,
  Raycaster,
  Vector3,
} from "three";
import {
  acceleratedRaycast,
  computeBoundsTree,
  disposeBoundsTree,
} from "three-mesh-bvh";
import { getManifest } from "workbox-build";

describe("serverless compiler and updated build dependencies", () => {
  it("emits and runs the shared Forms modules using Vercel's root-config NodeNext compiler mode", async () => {
    const root = process.cwd();
    await mkdir(join(root, ".build"), { recursive: true });
    const directory = await mkdtemp(
      join(root, ".build/serverless-typescript-"),
    );
    try {
      const config = JSON.parse(
        await readFile(join(root, "tsconfig.json"), "utf8"),
      );
      // @vercel/node supplies these defaults and explicitly enables JS emit.
      const { options, errors } = ts.convertCompilerOptionsFromJson(
        {
          target: "ES2021",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          esModuleInterop: true,
          ...config.compilerOptions,
          noEmit: false,
          outDir: directory,
        },
        root,
      );
      expect(errors).toEqual([]);
      const program = ts.createProgram(
        [resolve("shared/forms.ts"), resolve("shared/form-export.ts")],
        options,
      );
      const diagnostics = ts.getPreEmitDiagnostics(program);
      expect(
        diagnostics.map(
          (d) =>
            `${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`,
        ),
      ).toEqual([]);
      expect(program.emit().emitSkipped).toBe(false);
      const forms = await readFile(join(directory, "forms.js"), "utf8");
      expect(forms).toContain('"./form-choice.js"');
      expect(forms).not.toContain('"./form-choice.ts"');
      const run = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import {createTemplate} from ${JSON.stringify(join(directory, "forms.js"))};import {responseCsv} from ${JSON.stringify(join(directory, "form-export.js"))};if(!createTemplate('Build fixture').fields||!responseCsv([{answer:'=formula'}]).includes("'=formula"))throw Error('Shared runtime regression');`,
        ],
        { encoding: "utf8" },
      );
      expect(run.stderr).toBe("");
      expect(run.status).toBe(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 20000);

  it("keeps Workbox glob patterns, exclusions and revision hashing working with the maintained glob API", async () => {
    const directory = await mkdtemp(
      join(process.cwd(), ".build/workbox-glob-"),
    );
    try {
      await mkdir(join(directory, "assets"));
      await writeFile(join(directory, "offline.html"), "offline fixture");
      await writeFile(
        join(directory, "assets/public.js"),
        "console.log('fixture');",
      );
      await writeFile(join(directory, "assets/private.js"), "excluded fixture");
      const result = await getManifest({
        globDirectory: directory,
        globPatterns: ["**/*.{html,js}"],
        globIgnores: ["**/private.js"],
      });
      expect(result.warnings).toEqual([]);
      expect(result.manifestEntries.map((e) => e.url).sort()).toEqual([
        "assets/public.js",
        "offline.html",
      ]);
      expect(
        result.manifestEntries.every((e) => /^[a-f0-9]+$/.test(e.revision)),
      ).toBe(true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("preserves Drei's accelerated mesh raycast and bounds-tree lifecycle with the supported BVH release", () => {
    const require = createRequire(import.meta.url);
    const fromDrei = createRequire(require.resolve("@react-three/drei"));
    expect(fromDrei.resolve("three-mesh-bvh")).toBe(
      require.resolve("three-mesh-bvh"),
    );
    const geometry = new BoxGeometry(1, 1, 1);
    const material = new MeshBasicMaterial();
    const mesh = new Mesh(geometry, material);
    try {
      computeBoundsTree.call(geometry);
      mesh.raycast = acceleratedRaycast;
      const hits = new Raycaster(
        new Vector3(0, 0, 2),
        new Vector3(0, 0, -1),
      ).intersectObject(mesh);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0].distance).toBeCloseTo(1.5);
      disposeBoundsTree.call(geometry);
      expect(geometry.boundsTree).toBe(null);
    } finally {
      geometry.dispose();
      material.dispose();
    }
  });
});
