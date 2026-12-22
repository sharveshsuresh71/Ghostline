// Entry point for the container HEALTHCHECK. Exit code 0 means healthy, 1 means not healthy.
// Run in exec form from Dockerfile.api, so no shell quoting is involved.
import { probe } from "./health-probe.js";

const url = process.env["HEALTH_URL"] ?? "http://127.0.0.1:4000/api/health";
process.exitCode = (await probe(url)) ? 0 : 1;
