/** Seeds the labelled synthetic demo workspace once before the browser suite runs. */
export default async function globalSetup() {
  const res = await fetch("http://127.0.0.1:4000/api/demo/seed", {
    method: "POST",
    headers: {
      "x-ghostline-user": "demo-bob",
      "x-ghostline-workspace": "ws-demo",
      accept: "application/json",
    },
  });
  if (!res.ok) throw new Error(`Synthetic demo seed failed: HTTP ${res.status}`);
}
