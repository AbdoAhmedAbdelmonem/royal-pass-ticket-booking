"use client";

import { motion } from "framer-motion";
import { AlertTriangle, CheckCircle2, GitMerge, Globe } from "lucide-react";
import { M3_TRANSITION } from "@/lib/motion";

export interface NodeTelemetry {
  node_id: number;
  sql_address: string;
  build_tag: string;
  is_live: boolean;
  lbHealthy?: boolean;
  totalConnections?: number;
}

interface TopologyMotionGraphicProps {
  nodes: NodeTelemetry[];
  lbActive: boolean;
  lastActiveNode?: number | null;
}

const NODE_COORDS: Record<number, { x: number; y: number; port: string }> = {
  1: { x: 640, y: 74, port: ":26257" },
  2: { x: 640, y: 180, port: ":26258" },
  3: { x: 640, y: 286, port: ":26259" },
};

export function TopologyMotionGraphic({
  nodes,
  lbActive,
  lastActiveNode,
}: TopologyMotionGraphicProps) {
  const byId = new Map(nodes.map((n) => [Number(n.node_id), n]));
  const node1 = byId.get(1);
  const node2 = byId.get(2);
  const node3 = byId.get(3);
  const activeId = lastActiveNode != null ? Number(lastActiveNode) : null;
  const liveCount = nodes.filter((n) => n.is_live).length;

  return (
    <div className="rounded-3xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] p-5 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h2 className="text-base font-bold tracking-tight flex items-center gap-2">
            <GitMerge className="w-4 h-4 text-[var(--md-sys-color-primary)]" aria-hidden="true" />
            Live Cluster &amp; Load Balancer Choreography
          </h2>
          <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] mt-0.5">
            Animated SQL traffic flow: Next.js API → Round-Robin Load Balancer (:26250) → CockroachDB Raft Quorum
          </p>
        </div>
        <div
          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold"
          style={{
            backgroundColor:
              liveCount >= 2
                ? "var(--md-sys-color-success-container)"
                : "var(--md-sys-color-error-container)",
            color:
              liveCount >= 2
                ? "var(--md-sys-color-on-success-container)"
                : "var(--md-sys-color-on-error-container)",
          }}
        >
          {liveCount >= 2 ? (
            <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
          )}
          <span>Raft Quorum: {liveCount}/3 Live</span>
        </div>
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox="0 0 820 360"
          role="img"
          aria-label="Distributed topology showing Next.js connecting through Load Balancer port 26250 to CockroachDB nodes 1, 2, and 3"
          className="w-full min-w-[620px] h-auto select-none"
        >
          <defs>
            <linearGradient id="path-grad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="var(--md-sys-color-primary)" stopOpacity="0.3" />
              <stop offset="100%" stopColor="var(--md-sys-color-secondary)" stopOpacity="0.9" />
            </linearGradient>
          </defs>

          {/* App -> Load Balancer Path */}
          <path
            id="path-app-lb"
            d="M 165 180 L 315 180"
            stroke="var(--md-sys-color-primary)"
            strokeWidth="3"
            strokeDasharray={lbActive ? undefined : "6 6"}
            fill="none"
          />
          <motion.circle
            r="5"
            fill="var(--md-sys-color-primary)"
            animate={{ cx: [170, 310], opacity: [0, 1, 1, 0] }}
            transition={{
              duration: 1.4,
              repeat: Infinity,
              ease: "easeInOut",
            }}
            cy={180}
          />

          {/* Load Balancer -> Node Bezier Paths + Animated Packets */}
          {[1, 2, 3].map((nid) => {
            const node = byId.get(nid);
            const healthy = node ? node.is_live && node.lbHealthy !== false : false;
            const target = NODE_COORDS[nid];
            const pathD = `M 445 180 C 520 180, 520 ${target.y}, 580 ${target.y}`;
            const isRecent = activeId === nid;

            return (
              <g key={nid}>
                <path
                  d={pathD}
                  stroke={
                    healthy
                      ? isRecent
                        ? "var(--md-sys-color-secondary)"
                        : "var(--md-sys-color-outline-variant)"
                      : "var(--md-sys-color-error)"
                  }
                  strokeWidth={isRecent ? 3.5 : 2.2}
                  strokeDasharray={healthy ? undefined : "6 6"}
                  fill="none"
                />
                {healthy && (
                  <motion.circle
                    r={isRecent ? 5.5 : 4}
                    fill={
                      isRecent
                        ? "var(--md-sys-color-tertiary)"
                        : "var(--md-sys-color-secondary)"
                    }
                    animate={{
                      cx: [450, 515, 578],
                      cy: [180, (180 + target.y) / 2, target.y],
                      opacity: [0, 1, 1, 0],
                    }}
                    transition={{
                      duration: isRecent ? 1.0 : 1.9,
                      delay: nid * 0.35,
                      repeat: Infinity,
                      ease: [0.05, 0.7, 0.1, 1],
                    }}
                  />
                )}
              </g>
            );
          })}

          {/* Raft Replication Arcs between Nodes 1, 2, 3 */}
          <path
            d="M 760 88 C 800 120, 800 140, 760 172"
            stroke="var(--md-sys-color-outline)"
            strokeWidth="1.5"
            strokeDasharray="4 4"
            fill="none"
            opacity={node1?.is_live && node2?.is_live ? 0.75 : 0.2}
          />
          <path
            d="M 760 192 C 800 220, 800 245, 760 278"
            stroke="var(--md-sys-color-outline)"
            strokeWidth="1.5"
            strokeDasharray="4 4"
            fill="none"
            opacity={node2?.is_live && node3?.is_live ? 0.75 : 0.2}
          />
          <text
            x="792"
            y="184"
            textAnchor="middle"
            fill="var(--md-sys-color-on-surface-variant)"
            fontSize="10"
            fontWeight="600"
            transform="rotate(90 792 184)"
          >
            RAFT REPLICATION (3x)
          </text>

          {/* Left Card: Next.js App + psycopg3/pg */}
          <g transform="translate(20, 128)">
            <rect
              width="145"
              height="104"
              rx="18"
              fill="var(--md-sys-color-surface-container-high)"
              stroke="var(--md-sys-color-primary)"
              strokeWidth="1.5"
            />
            <foreignObject x="14" y="14" width="117" height="76">
              <div className="flex flex-col h-full justify-between text-[var(--md-sys-color-on-surface)]">
                <div className="flex items-center gap-1.5 text-xs font-bold">
                  <Globe className="w-4 h-4 text-[var(--md-sys-color-primary)]" />
                  <span>App Client</span>
                </div>
                <div className="text-[11px] text-[var(--md-sys-color-on-surface-variant)] leading-snug">
                  Next.js + psycopg3
                  <br />
                  40001 Retry + Failover
                </div>
              </div>
            </foreignObject>
          </g>

          {/* Center Card: Load Balancer */}
          <g transform="translate(315, 120)">
            <rect
              width="130"
              height="120"
              rx="20"
              fill="var(--md-sys-color-primary-container)"
              stroke="var(--md-sys-color-primary)"
              strokeWidth="2"
            />
            <foreignObject x="12" y="14" width="106" height="92">
              <div className="flex flex-col h-full justify-between text-[var(--md-sys-color-on-primary-container)]">
                <div className="text-xs font-bold">Load Balancer</div>
                <div className="font-mono-code text-[11px] font-semibold">
                  127.0.0.1:26250
                </div>
                <div className="text-[10.5px] opacity-85">
                  {lbActive ? "Round-Robin Active" : "Direct Failover Mode"}
                </div>
              </div>
            </foreignObject>
          </g>

          {/* Right Cards: CockroachDB Nodes 1, 2, 3 */}
          {[1, 2, 3].map((nid) => {
            const node = byId.get(nid);
            const pos = NODE_COORDS[nid];
            const isLive = Boolean(node?.is_live);
            const isRecent = activeId === nid;
            const textColor = isLive
              ? "var(--md-sys-color-on-surface)"
              : "var(--md-sys-color-on-error-container)";

            return (
              <g key={nid} transform={`translate(580, ${pos.y - 40})`}>
                <motion.g
                  animate={{ scale: isRecent ? 1.03 : 1 }}
                  transition={M3_TRANSITION.expressive}
                  style={{ transformOrigin: "90px 40px" }}
                >
                  <rect
                    width="180"
                    height="80"
                    rx="16"
                    fill={
                      isLive
                        ? "var(--md-sys-color-surface-container-highest)"
                        : "var(--md-sys-color-error-container)"
                    }
                    stroke={
                      isLive
                        ? isRecent
                          ? "var(--md-sys-color-secondary)"
                          : "var(--md-sys-color-outline-variant)"
                        : "var(--md-sys-color-error)"
                    }
                    strokeWidth={isRecent ? "2.4" : "1.6"}
                  />
                  <circle
                    cx="20"
                    cy="24"
                    r="4.5"
                    fill={isLive ? "var(--md-sys-color-success)" : "var(--md-sys-color-error)"}
                  />
                  <text
                    x="32"
                    y="28"
                    fill={textColor}
                    fontSize="13"
                    fontWeight="700"
                  >
                    Node {nid}
                  </text>
                  <rect
                    x="118"
                    y="14"
                    width="48"
                    height="20"
                    rx="10"
                    fill={
                      isLive
                        ? "var(--md-sys-color-success-container)"
                        : "var(--md-sys-color-error)"
                    }
                  />
                  <text
                    x="142"
                    y="28"
                    textAnchor="middle"
                    fill={
                      isLive
                        ? "var(--md-sys-color-on-success-container)"
                        : "var(--md-sys-color-on-error)"
                    }
                    fontSize="10"
                    fontWeight="800"
                  >
                    {isLive ? "LIVE" : "DOWN"}
                  </text>
                  <text
                    x="16"
                    y="58"
                    fill={textColor}
                    fontSize="11.5"
                    className="font-mono-code"
                    opacity="0.85"
                  >
                    {pos.port}
                  </text>
                  <text
                    x="164"
                    y="58"
                    textAnchor="end"
                    fill={textColor}
                    fontSize="11.5"
                    className="font-mono-code"
                    opacity="0.85"
                  >
                    {node?.totalConnections ?? 0} conn
                  </text>
                </motion.g>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
