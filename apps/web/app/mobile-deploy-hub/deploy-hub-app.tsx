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
import { createBoardSync, subscribeBoard } from "./board-live";
import { Board, BoardPlaceholder } from "./board-view";
import { createPoolsReader, readModule } from "./board-read";

export function DeployHubApp() {
  const [theme, toggle] = useTheme();
  const model = useRef(emptyModel());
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
  const poolReader = useRef<ReturnType<typeof createPoolsReader> | null>(null);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    let alive = true;
    let frame: number | undefined;
    const bump = () => {
      if (frame === undefined)
        frame = requestAnimationFrame(() => {
          frame = undefined;
          if (alive) setVersion((v) => v + 1);
        });
    };
    const sync = createBoardSync({
      fetchSnapshot: (signal) =>
        readModule("/api/modules/mobile-deploy-hub/status", signal),
      getModel: () => model.current,
      setModel: (m) => {
        model.current = m;
      },
      onLoad: (l) => {
        if (alive) setLoad(l);
      },
      bump,
      retryMs: 5000,
      after: (fn, ms) => setTimeout(fn, ms),
      cancelAfter: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    });
    const close = subscribeBoard({
      onEvent: (name, data, id) => sync.event(name, data, id),
      onStatus: (status, detail) => {
        if (alive) setStream({ status, detail });
      },
    });
    void sync.read();
    return () => {
      alive = false;
      close();
      sync.dispose();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, []);
  const rev = model.current.status?.registry.rev ?? null;
  useEffect(() => {
    const reader = createPoolsReader({
      read: (signal) =>
        readModule("/api/modules/mobile-deploy-hub/pools", signal),
      after: (fn, ms) => setTimeout(fn, ms),
      cancelAfter: (handle) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>),
      onPools: setPools,
      onSource: setPoolSource,
    });
    poolReader.current = reader;
    reader.want(model.current.status?.registry.rev ?? null);
    return () => {
      reader.dispose();
      poolReader.current = null;
    };
  }, []);
  useEffect(() => {
    poolReader.current?.want(rev);
  }, [rev]);
  const data = model.current.status;
  const freshness = boardFreshness({
    model: model.current,
    stream: stream.status,
    now,
  });
  void version;
  return (
    <div className="hub-root" data-theme={theme}>
      <HubShell current="mobile-deploy-hub">
        <Brand />
        <div className="hub-header-end">
          <SourceStrip
            sources={[
              model.current.source,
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
        {data ? (
          <Board
            board={buildBoard(data, pools, now)}
            freshness={freshness}
            now={now}
          />
        ) : (
          <BoardPlaceholder load={load} />
        )}
      </main>
    </div>
  );
}
