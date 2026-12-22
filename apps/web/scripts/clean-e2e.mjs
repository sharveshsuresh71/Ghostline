// Removes the end-to-end data directory so every run starts from the synthetic seed.
import { rmSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
rmSync(resolve(root, ".e2e-data"), { recursive: true, force: true });
console.log("cleaned .e2e-data");
