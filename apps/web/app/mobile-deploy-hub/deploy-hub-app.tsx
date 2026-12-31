"use client";
import { useEffect, useRef, useState } from "react";
import { Brand, ThemeToggle, useTheme } from "../hub/hub-app";
import { HubShell } from "../hub/hub-shell";
import { SourceStrip } from "../hub/ui";
import type { Source } from "../hub/types";
import type { StreamStatus } from "../hub/live-stream";
import {
  boardFreshness,
  buildBoard,
  emptyModel,
  type Pool,
} from "./board-model";
import { startBoard } from "./board-live";
import { Board, BoardPlaceholder } from "./board-view";
import { buildStrip } from "./signals-model";
import { CapacityPanel } from "./capacity-panel";
import { AddDevice } from "./add-device";

export function DeployHubApp() {
  const [theme, toggle] = useTheme();
  const board = useRef<ReturnType<typeof startBoard> | null>(null);
  const [version, setVersion] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [load, setLoad] = useState<{
    status: "loading" | "ok" | "error";
    error?: string;
  }>({ status: "loading" });
  const [stream, setStream] = useState<{
    status: StreamStatus;
    detail?: string;
  }>({ status: "connecting" });
  const [pools, setPools] = useState<Pool[]>([]);
  const [poolSource, setPoolSource] = useState<Source>({
    name: "pools",
    value: "loading",
  });
  // The render tick: ages and thresholds move with the page's own clock; it fetches nothing.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    let alive = true;
    let frame: number | undefined;
    const controller = startBoard({
      after: (fn, ms) => setTimeout(fn, ms),
      cancelAfter: (handle) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>),
      // A burst of frames renders once per animation frame.
      render: () => {
        if (frame !== undefined) return;
        frame = requestAnimationFrame(() => {
          frame = undefined;
          if (alive) setVersion((v) => v + 1);
        });
      },
      onLoad: (value) => {
        if (alive) setLoad(value);
      },
      onStream: (status, detail) => {
        if (alive) setStream({ status, detail });
      },
      onPools: (value) => {
        if (alive) setPools(value);
      },
      onPoolSource: (value) => {
        if (alive) setPoolSource(value);
      },
    });
    board.current = controller;
    return () => {
      alive = false;
      controller.close();
      board.current = null;
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, []);
  void version;
  const model = board.current?.model() ?? emptyModel();
  const data = model.status;
  const freshness = boardFreshness({ model, stream: stream.status, now });
  // Before any snapshot has landed the model's source says "loading"; a failed read must show as down in the strip too.
  const statusSource: Source =
    !data && load.status === "error"
      ? { ...model.source, value: "stale", down: true, detail: load.error }
      : model.source;
  return (
    <div className="hub-root" data-theme={theme}>
      <HubShell current="mobile-deploy-hub">
        <Brand />
        <div className="hub-header-end">
          <SourceStrip
            sources={[
              statusSource,
              poolSource,
              {
                name: "stream",
                value: stream.status,
                down: stream.status === "reconnecting",
                detail: stream.detail,
              },
            ]}
          />
          <ThemeToggle theme={theme} onToggle={toggle} />
        </div>
      </HubShell>
      <main className="hub-body" id="hub-content" role="main">
        <div className="mdh-heading">
          <p className="hub-label">System</p>
          <h1>Deploy hub</h1>
          <p className="hub-lede">
            Resources, holds and queues across the fleet.
          </p>
        </div>
        <AddDevice />
        {data ? (
          <Board
            rev={data.registry.rev}
            status={data}
            board={buildBoard(data, pools, now)}
            strip={buildStrip(data, now)}
            freshness={freshness}
            now={now}
          />
        ) : (
          <BoardPlaceholder load={load} />
        )}
        <CapacityPanel />
      </main>
    </div>
  );
}
