import type { RouteBody, RouteKey, RouteRes } from "@sektor/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiFailure } from "./api";

type GetKey = { [K in RouteKey]: K extends `GET ${string}` ? (RouteBody<K> extends undefined ? K : never) : never }[RouteKey];
const cache = new Map<string, unknown>();
export const clearCache = () => cache.clear();

export interface Resource<T> {
  data: T | undefined;
  error: ApiFailure | null;
  loading: boolean;
  reload: () => Promise<void>;
  /** Replaces the local copy after a mutation. */
  set: (next: T | ((previous: T | undefined) => T | undefined)) => void;
}

/** Loads a GET route, shows the last known copy immediately and refreshes it in the background. */
export function useApi<K extends GetKey>(key: K | null, options: { params?: Record<string, string | number>; query?: Record<string, string | number | undefined> } = {}): Resource<RouteRes<K>> {
  const id = key ? `${key} ${JSON.stringify(options)}` : "";
  const latest = useRef({ id, options });
  latest.current = { id, options };
  const [state, setState] = useState<{ id: string; data: RouteRes<K> | undefined; error: ApiFailure | null; loading: boolean }>(() => ({
    id, data: cache.get(id) as RouteRes<K> | undefined, error: null, loading: Boolean(key),
  }));

  const load = useCallback(async () => {
    if (!key) return;
    const ticket = latest.current.id;
    setState((previous) => ({ id: ticket, data: previous.id === ticket ? previous.data : (cache.get(ticket) as RouteRes<K> | undefined), error: null, loading: true }));
    try {
      const request = api as (route: GetKey, input: { params?: Record<string, string | number>; query?: Record<string, string | number | undefined> }) => Promise<unknown>;
      const data = (await request(key, latest.current.options)) as RouteRes<K>;
      cache.set(ticket, data);
      if (latest.current.id === ticket) setState({ id: ticket, data, error: null, loading: false });
    } catch (error) {
      if (latest.current.id !== ticket) return;
      const failure = error instanceof ApiFailure ? error : new ApiFailure("INTERNAL", "Something went wrong.");
      setState((previous) => ({ ...previous, error: failure, loading: false }));
    }
  }, [key]);

  useEffect(() => { void load(); }, [load, id]);

  const set = useCallback<Resource<RouteRes<K>>["set"]>((next) => {
    setState((previous) => {
      const data = typeof next === "function" ? (next as (value: RouteRes<K> | undefined) => RouteRes<K> | undefined)(previous.data) : next;
      cache.set(previous.id, data);
      return { ...previous, data };
    });
  }, []);

  const current = state.id === id;
  return { data: current ? state.data : (cache.get(id) as RouteRes<K> | undefined), error: current ? state.error : null, loading: current ? state.loading : true, reload: load, set };
}
