import { useCallback, useMemo, useState } from 'react';
import type { BoardAnalysis, BoardDef, ValveStates } from '../types';
import { analyzeBoard, diffOutlets, solveRepair } from '../engine/graph';
import type { RepairResult } from '../types';

interface Snapshot {
  states: ValveStates;
  analysis: BoardAnalysis;
  label: string;
}

interface HistoryEntry {
  states: ValveStates;
  selectedOutlet: string | null;
  highlightNode: string | null;
}

const defaultValves = (board: BoardDef): ValveStates =>
  Object.fromEntries(board.nodes.filter((n) => n.kind === 'valve').map((n) => [n.id, 'open']));

export interface RepairRequest {
  target: string;
  isolated: string[];
}

export function useValveBoard(board: BoardDef) {
  const [states, setStates] = useState<ValveStates>(() => defaultValves(board));
  const [locked, setLocked] = useState<Set<string>>(new Set());
  const [selectedOutlet, setSelectedOutlet] = useState<string | null>(null);
  const [highlightNode, setHighlightNode] = useState<string | null>(null);
  const [before, setBefore] = useState<Snapshot | null>(null);
  const [repairReq, setRepairReq] = useState<RepairRequest | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);

  const analysis = useMemo(() => analyzeBoard(board, states), [board, states]);

  const pushHistory = useCallback(
    (prev: ValveStates, prevOutlet: string | null, prevHighlight: string | null) => {
      setHistory((h) => [...h.slice(-30), { states: prev, selectedOutlet: prevOutlet, highlightNode: prevHighlight }]);
    },
    [],
  );

  const toggleValve = useCallback(
    (id: string) => {
      if (locked.has(id)) return;
      pushHistory(states, selectedOutlet, highlightNode);
      setStates((s) => ({ ...s, [id]: s[id] === 'closed' ? 'open' : 'closed' }));
    },
    [locked, states, selectedOutlet, highlightNode, pushHistory],
  );

  const toggleLock = useCallback((id: string) => {
    setLocked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectOutlet = useCallback((id: string | null) => {
    setSelectedOutlet((cur) => (cur === id ? null : id));
  }, []);

  const focusNode = useCallback((id: string | null) => setHighlightNode(id), []);

  const applyPreset = useCallback(
    (valves: Record<string, ValveStates[string]>) => {
      pushHistory(states, selectedOutlet, highlightNode);
      setStates({ ...defaultValves(board), ...valves });
      setLocked(new Set());
    },
    [board, states, selectedOutlet, highlightNode, pushHistory],
  );

  const resetAll = useCallback(() => {
    pushHistory(states, selectedOutlet, highlightNode);
    setStates(defaultValves(board));
    setLocked(new Set());
    setSelectedOutlet(null);
    setHighlightNode(null);
    setBefore(null);
    setRepairReq(null);
  }, [board, states, selectedOutlet, highlightNode, pushHistory]);

  const captureBefore = useCallback(() => {
    setBefore({ states: { ...states }, analysis, label: '开关前' });
  }, [states, analysis]);

  const clearSnapshot = useCallback(() => setBefore(null), []);

  const undo = useCallback(() => {
    setHistory((h) => {
      if (h.length === 0) return h;
      const last = h[h.length - 1];
      setStates(last.states);
      setSelectedOutlet(last.selectedOutlet);
      setHighlightNode(last.highlightNode);
      return h.slice(0, -1);
    });
  }, []);

  const applyChanges = useCallback(
    (changes: { valveId: string; to: 'open' | 'closed' }[]) => {
      pushHistory(states, selectedOutlet, highlightNode);
      setStates((s) => {
        const next = { ...s };
        for (const c of changes) next[c.valveId] = c.to;
        return next;
      });
    },
    [states, selectedOutlet, highlightNode, pushHistory],
  );

  const repairResult: RepairResult | null = useMemo(() => {
    if (!repairReq) return null;
    return solveRepair(board, states, locked, repairReq.target, repairReq.isolated);
  }, [board, states, locked, repairReq]);

  const diff = useMemo(
    () => (before ? diffOutlets(before.analysis, analysis) : null),
    [before, analysis],
  );

  return {
    states,
    locked,
    analysis,
    selectedOutlet,
    highlightNode,
    before,
    diff,
    repairReq,
    repairResult,
    canUndo: history.length > 0,
    toggleValve,
    toggleLock,
    selectOutlet,
    focusNode,
    applyPreset,
    resetAll,
    captureBefore,
    clearSnapshot,
    setRepairReq,
    undo,
    applyChanges,
  };
}
