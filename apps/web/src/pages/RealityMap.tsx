import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import cytoscape, { type Core } from "cytoscape";
import { apiGet, GraphSchema, type GraphData } from "../lib/api";
import { projectKeys, traverse } from "../lib/graph-traversal";
import { Empty, ErrorState, Loading } from "../components/States";

type Mode = "none" | "upstream" | "downstream";
const CATEGORY_COLOR: Record<string, string> = { DONE: "#10b981", IN_PROGRESS: "#38bdf8", TODO: "#64748b" };

export function RealityMap() {
  const [params, setParams] = useSearchParams();
  const focus = params.get("issue") ?? "";
  const [data, setData] = useState<GraphData | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("none");
  const [project, setProject] = useState("");
  const [flagged, setFlagged] = useState(false);
  const [search, setSearch] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const [highlightCount, setHighlightCount] = useState(0);
  const cyRef = useRef<Core | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    const qs = focus ? `?issueKey=${encodeURIComponent(focus)}` : "";
    apiGet(`/api/graph${qs}`, GraphSchema)
      .then(setData)
      .catch(setError)
      .finally(() => setLoading(false));
  }, [focus, reload]);

  const visible = useMemo(() => {
    if (!data) return { nodes: [] as GraphData["nodes"], edges: [] as GraphData["edges"] };
    const keep = new Set(
      data.nodes
        .filter(
          (n) =>
            (!project || n.projectKey === project) &&
            (!flagged || n.findingIds.length > 0) &&
            (!search || n.key.toLowerCase().includes(search.toLowerCase())),
        )
        .map((n) => n.id),
    );
    return {
      nodes: data.nodes.filter((n) => keep.has(n.id)),
      edges: data.edges.filter((e) => keep.has(e.source) && keep.has(e.target)),
    };
  }, [data, project, flagged, search]);

  // Render the graph whenever the visible data changes.
  useEffect(() => {
    if (!containerRef.current || visible.nodes.length === 0) {
      cyRef.current?.destroy();
      cyRef.current = null;
      return;
    }
    const cy = cytoscape({
      container: containerRef.current,
      elements: [
        ...visible.nodes.map((n) => ({
          data: { id: n.id, label: n.key, category: n.statusCategory, release: n.isRelease, flagged: n.findingIds.length > 0 },
        })),
        ...visible.edges.map((e) => ({ data: { id: e.id, source: e.source, target: e.target, type: e.type } })),
      ],
      style: [
        {
          selector: "node",
          style: {
            label: "data(label)",
            color: "#e2e8f0",
            "font-size": 11,
            "text-valign": "bottom",
            "text-margin-y": 6,
            "background-color": (ele: cytoscape.NodeSingular) => CATEGORY_COLOR[ele.data("category") as string] ?? "#64748b",
            width: 26,
            height: 26,
            "border-width": 2,
            "border-color": "#0f172a",
          },
        },
        { selector: "node[?release]", style: { shape: "round-rectangle", width: 34, height: 28 } },
        { selector: "node[?flagged]", style: { "border-color": "#f59e0b", "border-width": 3 } },
        { selector: "node:selected", style: { "border-color": "#f8fafc", "border-width": 4 } },
        {
          selector: "edge",
          style: {
            width: 2,
            "line-color": "#475569",
            "target-arrow-color": "#475569",
            "target-arrow-shape": "triangle",
            "curve-style": "bezier",
          },
        },
        { selector: ".dim", style: { opacity: 0.18 } },
        { selector: ".hl-node", style: { "background-color": "#f97316" } },
        { selector: ".hl-edge", style: { "line-color": "#f97316", "target-arrow-color": "#f97316", width: 3 } },
      ],
      layout: { name: "breadthfirst", directed: true, padding: 30, spacingFactor: 1.2 },
      minZoom: 0.3,
      maxZoom: 2.5,
    });
    cy.on("tap", "node", (evt) => setSelected(evt.target.id()));
    cy.on("tap", (evt) => {
      if (evt.target === cy) setSelected(null);
    });
    cyRef.current = cy;
    return () => {
      cy.destroy();
      if (cyRef.current === cy) cyRef.current = null;
    };
  }, [visible]);

  // Upstream/downstream highlighting is applied on top of the rendered graph.
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.elements().removeClass("dim hl-node hl-edge");
    if (!selected || mode === "none") {
      setHighlightCount(0);
      return;
    }
    const reach = traverse(visible.edges, selected, mode);
    cy.elements().addClass("dim");
    for (const id of reach.nodes) cy.getElementById(id).removeClass("dim").addClass("hl-node");
    for (const id of reach.edges) cy.getElementById(id).removeClass("dim").addClass("hl-edge");
    setHighlightCount(reach.nodes.size);
  }, [selected, mode, visible]);

  const node = useMemo(
    () => visible.nodes.find((n) => n.id === selected) ?? data?.nodes.find((n) => n.id === selected) ?? null,
    [visible, data, selected],
  );
  const reachCounts = useMemo(() => {
    if (!node) return null;
    return {
      up: traverse(visible.edges, node.id, "upstream").nodes.size - 1,
      down: traverse(visible.edges, node.id, "downstream").nodes.size - 1,
    };
  }, [node, visible.edges]);

  const onFocus = useCallback(
    (key: string) => {
      setParams(key ? { issue: key } : {}, { replace: true });
      setSelected(null);
    },
    [setParams],
  );

  if (loading && !data) return <Loading label="Loading dependency graph" />;
  if (error) return <ErrorState error={error} retry={() => setReload((r) => r + 1)} />;
  if (!data) return <Empty title="No graph data returned" />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-100">Reality Map</h1>
          <p className="text-sm text-slate-500">
            Dependency graph from <code className="text-slate-400">/api/graph</code> · dataset{" "}
            <span className="text-amber-300">{data.dataset}</span>
            {focus && (
              <>
                {" "}
                · focused on <span className="text-slate-300">{focus}</span> (
                <button className="text-sky-300 hover:underline" onClick={() => onFocus("")}>
                  show all
                </button>
                )
              </>
            )}
          </p>
        </div>
        <div className="flex gap-2 text-xs">
          <button
            onClick={() => cyRef.current?.fit(undefined, 30)}
            className="rounded-md border border-slate-700 px-3 py-1.5 hover:bg-slate-800"
          >
            Fit
          </button>
          <button
            onClick={() => cyRef.current?.zoom({ level: (cyRef.current?.zoom() ?? 1) * 1.2, renderedPosition: { x: 0, y: 0 } })}
            className="rounded-md border border-slate-700 px-3 py-1.5 hover:bg-slate-800"
          >
            Zoom +
          </button>
        </div>
      </div>

      <div className="grid gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4 md:grid-cols-5">
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          Search key
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="e.g. OPS-8"
            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-200"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          Project
          <select
            aria-label="Project filter"
            value={project}
            onChange={(e) => setProject(e.target.value)}
            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-200"
          >
            <option value="">All projects</option>
            {projectKeys(data.nodes).map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          Traversal
          <select
            aria-label="Traversal"
            value={mode}
            onChange={(e) => setMode(e.target.value as Mode)}
            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-200"
          >
            <option value="none">No highlight</option>
            <option value="upstream">Upstream: must finish first</option>
            <option value="downstream">Downstream: blocked by it</option>
          </select>
        </label>
        <label className="flex items-center gap-2 self-end text-xs text-slate-400">
          <input type="checkbox" checked={flagged} onChange={(e) => setFlagged(e.target.checked)} /> Only issues with findings
        </label>
        <p className="self-end text-xs text-slate-500">
          {visible.nodes.length} nodes · {visible.edges.length} dependency edges
        </p>
      </div>

      {data.nodes.length === 0 ? (
        <Empty title="The graph has no nodes">Seed the synthetic demo from the Integrations page.</Empty>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
          <div className="relative">
            {visible.nodes.length === 0 ? (
              <Empty title="No nodes match the current filters" />
            ) : (
              <div
                ref={containerRef}
                data-testid="reality-map"
                data-node-count={visible.nodes.length}
                data-highlight-count={highlightCount}
                role="img"
                aria-label="Dependency graph"
                className="h-[560px] w-full rounded-xl border border-slate-800 bg-slate-950"
              />
            )}
            {visible.nodes.length > 0 && (
              <ul aria-label="Nodes (keyboard accessible)" className="mt-3 flex flex-wrap gap-2">
                {visible.nodes.map((n) => (
                  <li key={n.id}>
                    <button
                      onClick={() => setSelected(n.id)}
                      aria-pressed={selected === n.id}
                      className="rounded border border-slate-700 px-2 py-0.5 font-mono text-xs text-slate-300 hover:bg-slate-800"
                    >
                      Select node {n.key}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-2 flex flex-wrap gap-4 text-xs text-slate-500">
              <span>
                <span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-sky-400" />
                in progress
              </span>
              <span>
                <span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-emerald-500" />
                done
              </span>
              <span>
                <span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-slate-500" />
                to do
              </span>
              <span>
                <span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm border-2 border-amber-400 bg-slate-700" />
                has findings
              </span>
              <span>rounded rectangle = release · arrow = "blocks"</span>
            </div>
          </div>

          <aside aria-label="Node details" className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 text-sm">
            {!node ? (
              <p className="text-slate-500">Select a node to see its details and dependency paths.</p>
            ) : (
              <div className="space-y-3">
                <div>
                  <p className="font-mono text-base text-slate-100">{node.key}</p>
                  <p className="text-slate-300">{node.summary}</p>
                </div>
                <dl className="grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <dt className="text-slate-500">Status</dt>
                    <dd className="text-slate-200">{node.status}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Project</dt>
                    <dd className="text-slate-200">{node.projectKey ?? "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Priority</dt>
                    <dd className="text-slate-200">{node.priority}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Type</dt>
                    <dd className="text-slate-200">{node.isRelease ? "Release" : "Issue"}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Must finish first</dt>
                    <dd className="text-slate-200">{reachCounts?.up ?? 0}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Blocked by it</dt>
                    <dd className="text-slate-200">{reachCounts?.down ?? 0}</dd>
                  </div>
                </dl>
                <div>
                  <p className="text-xs text-slate-500">Findings</p>
                  {node.findingIds.length === 0 ? (
                    <p className="text-slate-500">None</p>
                  ) : (
                    <ul className="mt-1 space-y-1">
                      {node.findingIds.map((fid) => (
                        <li key={fid}>
                          <Link to={`/findings/${encodeURIComponent(fid)}`} className="font-mono text-xs text-sky-300 hover:underline">
                            {fid}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="flex flex-wrap gap-2 pt-2">
                  <button
                    onClick={() => onFocus(node.key)}
                    className="rounded-md border border-slate-700 px-2.5 py-1 text-xs hover:bg-slate-800"
                  >
                    Focus neighbourhood
                  </button>
                  <button
                    onClick={() => setMode(mode === "upstream" ? "none" : "upstream")}
                    className="rounded-md border border-slate-700 px-2.5 py-1 text-xs hover:bg-slate-800"
                  >
                    Toggle upstream
                  </button>
                  <button
                    onClick={() => setMode(mode === "downstream" ? "none" : "downstream")}
                    className="rounded-md border border-slate-700 px-2.5 py-1 text-xs hover:bg-slate-800"
                  >
                    Toggle downstream
                  </button>
                </div>
                <p className="text-xs text-slate-600">
                  Source record links are shown in the investigation view for each finding. This synthetic issue has no live Jira URL.
                </p>
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
