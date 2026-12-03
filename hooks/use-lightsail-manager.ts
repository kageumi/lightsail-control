"use client"

import { useCallback, useEffect, useRef, useState } from "react"

import type {
  DiscoverResponse,
  IpHistoryRecord,
  LightsailAction,
  LightsailInstanceSummary,
} from "@/lib/lightsail/types"

const LAST_TARGET_KEY = "lightsail:last-target"
const IP_HISTORY_KEY = "lightsail:ip-history"
const MAX_HISTORY_RECORDS = 20
const POLL_INTERVAL_MS = 3000
const MAX_POLL_CONSECUTIVE_ERRORS = 2
const ROTATE_STEP_TIMEOUT_MS = 180_000
const ACTION_POLL_TIMEOUT_MS = 90_000

export type RotationPhase =
  | "idle"
  | "stopping"
  | "waiting_stop"
  | "starting"
  | "waiting_start"
  | "done"
  | "error"

export interface RotationResult {
  oldIp: string | null
  newIp: string
  changed: boolean
  durationMs: number
}

interface StoredTarget {
  region: string
  name: string
}

interface ApiErrorPayload {
  error?: string
  code?: string
}

interface HttpError extends Error {
  status?: number
  code?: string
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError"
}

function isTransientPollError(err: unknown): boolean {
  if (isAbortError(err)) return false
  const typed = err as HttpError | undefined
  if (typed?.code === "MISSING_CREDENTIALS") return false
  if (
    typeof typed?.status === "number" &&
    (typed.status === 400 ||
      typed.status === 401 ||
      typed.status === 403 ||
      typed.status === 404)
  ) {
    return false
  }
  return true
}

async function parseJsonSafe<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T
  } catch {
    return null
  }
}

function readStoredTarget(): StoredTarget | null {
  if (typeof window === "undefined") return null
  try {
    const raw = window.localStorage.getItem(LAST_TARGET_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<StoredTarget> | null
    if (
      parsed &&
      typeof parsed.region === "string" &&
      typeof parsed.name === "string" &&
      parsed.region.trim().length > 0 &&
      parsed.name.trim().length > 0
    ) {
      return { region: parsed.region.trim(), name: parsed.name.trim() }
    }
  } catch {
    // ignore storage parse error
  }
  return null
}

function writeStoredTarget(target: StoredTarget | null) {
  if (typeof window === "undefined") return
  try {
    if (!target) {
      window.localStorage.removeItem(LAST_TARGET_KEY)
    } else {
      window.localStorage.setItem(LAST_TARGET_KEY, JSON.stringify(target))
    }
  } catch {
    // ignore storage write error
  }
}

function isValidHistoryRecord(item: unknown): item is IpHistoryRecord {
  if (!item || typeof item !== "object") return false
  const rec = item as Partial<IpHistoryRecord>
  return (
    typeof rec.id === "string" &&
    typeof rec.timestamp === "string" &&
    typeof rec.region === "string" &&
    typeof rec.instanceName === "string" &&
    (rec.oldIp === null || typeof rec.oldIp === "string") &&
    typeof rec.newIp === "string" &&
    typeof rec.durationMs === "number"
  )
}

function readIpHistory(): IpHistoryRecord[] {
  if (typeof window === "undefined") return []
  try {
    const raw = window.localStorage.getItem(IP_HISTORY_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isValidHistoryRecord).slice(0, MAX_HISTORY_RECORDS)
  } catch {
    return []
  }
}

function writeIpHistory(records: IpHistoryRecord[]) {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(IP_HISTORY_KEY, JSON.stringify(records))
  } catch {
    // ignore storage write error
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"))
      return
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      window.clearTimeout(timer)
      reject(new DOMException("Aborted", "AbortError"))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

export function useLightsailManager() {
  const [instance, setInstance] = useState<LightsailInstanceSummary | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [missingCredentials, setMissingCredentials] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [scanMeta, setScanMeta] = useState<{
    scannedRegions: number
    failedRegions: string[]
    durationMs: number
  } | null>(null)
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null)

  const [rotationPhase, setRotationPhase] = useState<RotationPhase>("idle")
  const [rotationElapsedMs, setRotationElapsedMs] = useState(0)
  const [rotationResult, setRotationResult] = useState<RotationResult | null>(null)
  const [activeAction, setActiveAction] = useState<LightsailAction | null>(null)
  const [ipHistory, setIpHistory] = useState<IpHistoryRecord[]>([])

  const mutationAbortRef = useRef<AbortController | null>(null)
  const queryAbortRef = useRef<AbortController | null>(null)
  const elapsedTimerRef = useRef<number | null>(null)
  const isMutatingRef = useRef(false)
  const isDiscoveringRef = useRef(false)
  const isRefreshingRef = useRef(false)

  const clearElapsedTimer = useCallback(() => {
    if (elapsedTimerRef.current !== null) {
      window.clearInterval(elapsedTimerRef.current)
      elapsedTimerRef.current = null
    }
  }, [])

  const fetchInstance = useCallback(
    async (region: string, name: string, signal?: AbortSignal) => {
      const res = await fetch(
        `/api/lightsail/instance?region=${encodeURIComponent(region)}&name=${encodeURIComponent(name)}`,
        { cache: "no-store", signal }
      )
      const data = await parseJsonSafe<{ instance?: LightsailInstanceSummary } & ApiErrorPayload>(
        res
      )

      if (!res.ok) {
        const err = new Error(data?.error || `获取实例状态失败 (${res.status})`) as HttpError
        err.status = res.status
        err.code = data?.code
        throw err
      }

      if (!data?.instance) {
        throw new Error("实例响应为空")
      }
      return data.instance
    },
    []
  )

  const sendAction = useCallback(
    async (
      region: string,
      instanceName: string,
      action: LightsailAction,
      signal?: AbortSignal
    ) => {
      const res = await fetch("/api/lightsail/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ region, instanceName, action }),
        signal,
      })
      const data = await parseJsonSafe<ApiErrorPayload & { ok?: boolean }>(res)
      if (!res.ok) {
        const err = new Error(
          data?.error || `执行 ${action} 操作失败 (${res.status})`
        ) as HttpError
        err.status = res.status
        err.code = data?.code
        throw err
      }
    },
    []
  )

  const discover = useCallback(async (clearCache = false) => {
    if (isDiscoveringRef.current || isMutatingRef.current) return
    isDiscoveringRef.current = true

    queryAbortRef.current?.abort()
    const controller = new AbortController()
    queryAbortRef.current = controller

    if (clearCache) {
      writeStoredTarget(null)
    }
    setIsLoading(true)
    setError(null)
    setMissingCredentials(false)

    try {
      const res = await fetch("/api/lightsail/discover", {
        cache: "no-store",
        signal: controller.signal,
      })
      const data = await parseJsonSafe<DiscoverResponse & ApiErrorPayload>(res)

      if (!res.ok) {
        if (data?.code === "MISSING_CREDENTIALS") {
          setMissingCredentials(true)
          setInstance(null)
          return
        }
        throw new Error(data?.error || `扫描 Lightsail 区域失败 (${res.status})`)
      }

      if (!data) {
        throw new Error("扫描响应格式无效")
      }

      setScanMeta({
        scannedRegions: data.scannedRegions,
        failedRegions: data.failedRegions,
        durationMs: data.durationMs,
      })
      setInstance(data.instance)
      setLastRefreshedAt(new Date().toISOString())

      if (data.instance) {
        writeStoredTarget({ region: data.instance.region, name: data.instance.name })
      } else {
        writeStoredTarget(null)
      }
    } catch (err) {
      if (isAbortError(err)) return
      setError(err instanceof Error ? err.message : "扫描失败")
    } finally {
      if (queryAbortRef.current === controller) {
        queryAbortRef.current = null
      }
      isDiscoveringRef.current = false
      setIsLoading(false)
    }
  }, [])

  const initialLoad = useCallback(async () => {
    setIsLoading(true)
    setError(null)
    setMissingCredentials(false)

    const cached = readStoredTarget()
    if (cached) {
      const controller = new AbortController()
      queryAbortRef.current = controller
      try {
        const found = await fetchInstance(cached.region, cached.name, controller.signal)
        setInstance(found)
        setLastRefreshedAt(new Date().toISOString())
        setIsLoading(false)
        return
      } catch (err) {
        if (isAbortError(err)) return
        const typed = err as HttpError
        if (typed.code === "MISSING_CREDENTIALS") {
          setMissingCredentials(true)
          setInstance(null)
          setIsLoading(false)
          return
        }
        // Cached target may have been deleted or moved; fall back to full discovery.
        writeStoredTarget(null)
      } finally {
        if (queryAbortRef.current === controller) {
          queryAbortRef.current = null
        }
      }
    }

    await discover(false)
  }, [discover, fetchInstance])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => {
      if (!active) return
      setIpHistory(readIpHistory())
      void initialLoad()
    })

    return () => {
      active = false
      mutationAbortRef.current?.abort()
      queryAbortRef.current?.abort()
      clearElapsedTimer()
    }
  }, [clearElapsedTimer, initialLoad])

  const refresh = useCallback(async () => {
    if (isRefreshingRef.current || isDiscoveringRef.current || isMutatingRef.current) {
      return
    }
    if (!instance) {
      await discover(false)
      return
    }

    isRefreshingRef.current = true
    queryAbortRef.current?.abort()
    const controller = new AbortController()
    queryAbortRef.current = controller

    setIsRefreshing(true)
    setError(null)
    try {
      const updated = await fetchInstance(instance.region, instance.name, controller.signal)
      setInstance(updated)
      setLastRefreshedAt(new Date().toISOString())
    } catch (err) {
      if (isAbortError(err)) return
      const typed = err as HttpError
      if (typed.code === "MISSING_CREDENTIALS") {
        setMissingCredentials(true)
      } else {
        setError(typed.message || "刷新实例状态失败")
      }
    } finally {
      if (queryAbortRef.current === controller) {
        queryAbortRef.current = null
      }
      isRefreshingRef.current = false
      setIsRefreshing(false)
    }
  }, [discover, fetchInstance, instance])

  const pollUntil = useCallback(
    async (
      region: string,
      name: string,
      predicate: (inst: LightsailInstanceSummary) => boolean,
      timeoutMs: number,
      signal: AbortSignal
    ): Promise<LightsailInstanceSummary> => {
      const deadline = Date.now() + timeoutMs
      let consecutiveErrors = 0

      while (Date.now() < deadline) {
        await sleep(POLL_INTERVAL_MS, signal)
        try {
          const current = await fetchInstance(region, name, signal)
          consecutiveErrors = 0
          setInstance(current)
          setLastRefreshedAt(new Date().toISOString())
          if (predicate(current)) {
            return current
          }
        } catch (err) {
          if (signal.aborted || isAbortError(err)) {
            throw err
          }
          consecutiveErrors += 1
          if (!isTransientPollError(err) || consecutiveErrors > MAX_POLL_CONSECUTIVE_ERRORS) {
            throw err
          }
        }
      }
      throw new Error("等待实例状态变更超时，请稍后点击刷新查看最新状态")
    },
    [fetchInstance]
  )

  const rotateIpv4 = useCallback(async () => {
    if (!instance || isMutatingRef.current) return
    isMutatingRef.current = true

    queryAbortRef.current?.abort()
    mutationAbortRef.current?.abort()
    const controller = new AbortController()
    mutationAbortRef.current = controller

    const startedAt = Date.now()
    const oldIp = instance.publicIpAddress
    setError(null)
    setRotationResult(null)
    setRotationElapsedMs(0)

    clearElapsedTimer()
    elapsedTimerRef.current = window.setInterval(() => {
      setRotationElapsedMs(Date.now() - startedAt)
    }, 500)

    try {
      let current = instance

      if (current.state !== "stopped") {
        if (current.state !== "stopping") {
          setRotationPhase("stopping")
          await sendAction(current.region, current.name, "stop", controller.signal)
        }
        setRotationPhase("waiting_stop")
        current = await pollUntil(
          current.region,
          current.name,
          (inst) => inst.state === "stopped",
          ROTATE_STEP_TIMEOUT_MS,
          controller.signal
        )
      }

      setRotationPhase("starting")
      await sendAction(current.region, current.name, "start", controller.signal)

      setRotationPhase("waiting_start")
      current = await pollUntil(
        current.region,
        current.name,
        (inst) => inst.state === "running" && Boolean(inst.publicIpAddress),
        ROTATE_STEP_TIMEOUT_MS,
        controller.signal
      )

      const durationMs = Date.now() - startedAt
      const newIp = current.publicIpAddress ?? ""
      setRotationElapsedMs(durationMs)
      setRotationPhase("done")
      setRotationResult({
        oldIp,
        newIp,
        changed: Boolean(oldIp && newIp && oldIp !== newIp),
        durationMs,
      })

      if (newIp) {
        const entry: IpHistoryRecord = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: new Date().toISOString(),
          region: current.region,
          instanceName: current.name,
          oldIp,
          newIp,
          durationMs,
        }
        setIpHistory((prev) => {
          const next = [entry, ...prev].slice(0, MAX_HISTORY_RECORDS)
          writeIpHistory(next)
          return next
        })
      }
    } catch (err) {
      if (isAbortError(err)) {
        return
      }
      setRotationPhase("error")
      setError(err instanceof Error ? err.message : "更换 IPv4 失败")
    } finally {
      if (mutationAbortRef.current === controller) {
        mutationAbortRef.current = null
      }
      isMutatingRef.current = false
      clearElapsedTimer()
    }
  }, [clearElapsedTimer, instance, pollUntil, sendAction])

  const runPowerAction = useCallback(
    async (action: LightsailAction) => {
      if (!instance || isMutatingRef.current) return
      isMutatingRef.current = true

      queryAbortRef.current?.abort()
      mutationAbortRef.current?.abort()
      const controller = new AbortController()
      mutationAbortRef.current = controller

      setError(null)
      setActiveAction(action)

      try {
        await sendAction(instance.region, instance.name, action, controller.signal)
        const immediate = await fetchInstance(
          instance.region,
          instance.name,
          controller.signal
        )
        setInstance(immediate)
        setLastRefreshedAt(new Date().toISOString())

        const targetState = action === "stop" ? "stopped" : "running"
        if (immediate.state !== targetState || (action === "start" && !immediate.publicIpAddress)) {
          await pollUntil(
            instance.region,
            instance.name,
            (inst) =>
              inst.state === targetState &&
              (targetState !== "running" || Boolean(inst.publicIpAddress)),
            ACTION_POLL_TIMEOUT_MS,
            controller.signal
          )
        }
      } catch (err) {
        if (isAbortError(err)) {
          return
        }
        setError(err instanceof Error ? err.message : "执行电源操作失败")
      } finally {
        if (mutationAbortRef.current === controller) {
          mutationAbortRef.current = null
        }
        isMutatingRef.current = false
        setActiveAction(null)
      }
    },
    [fetchInstance, instance, pollUntil, sendAction]
  )

  const clearHistory = useCallback(() => {
    setIpHistory([])
    writeIpHistory([])
  }, [])

  const rediscover = useCallback(() => discover(true), [discover])

  const isRotating =
    rotationPhase === "stopping" ||
    rotationPhase === "waiting_stop" ||
    rotationPhase === "starting" ||
    rotationPhase === "waiting_start"

  return {
    instance,
    isLoading,
    isRefreshing,
    missingCredentials,
    error,
    scanMeta,
    lastRefreshedAt,
    rotationPhase,
    rotationElapsedMs,
    rotationResult,
    isRotating,
    activeAction,
    ipHistory,
    refresh,
    rediscover,
    rotateIpv4,
    runPowerAction,
    clearHistory,
  }
}
