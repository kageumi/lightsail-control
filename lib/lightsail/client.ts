import { getCloudflareContext } from "@opennextjs/cloudflare"
import { AwsClient } from "aws4fetch"
import { NextResponse } from "next/server"

import type {
  DiscoverResponse,
  LightsailAction,
  LightsailInstanceSummary,
  LightsailPortInfo,
} from "./types"

export const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const

export function jsonNoStore<T>(data: T, status = 200): NextResponse<T> {
  return NextResponse.json(data, { status, headers: NO_STORE_HEADERS })
}

export function lightsailErrorResponse(err: unknown, fallbackMessage: string) {
  if (err instanceof MissingCredentialsError) {
    return jsonNoStore({ error: err.message, code: err.code }, err.status)
  }
  if (err instanceof LightsailApiError) {
    return jsonNoStore({ error: err.message, code: err.awsCode }, err.status)
  }
  return jsonNoStore(
    {
      error: err instanceof Error && err.message ? err.message : fallbackMessage,
      code: "INTERNAL_ERROR",
    },
    500
  )
}

const REGION_PATTERN = /^[a-z]{2}-[a-z]+-\d+$/
const INSTANCE_NAME_PATTERN = /^[a-zA-Z0-9._-]+$/

export const FALLBACK_LIGHTSAIL_REGIONS = [
  "ap-northeast-1",
  "ap-northeast-2",
  "ap-south-1",
  "ap-southeast-1",
  "ap-southeast-2",
  "ap-southeast-3",
  "ca-central-1",
  "eu-central-1",
  "eu-north-1",
  "eu-west-1",
  "eu-west-2",
  "eu-west-3",
  "us-east-1",
  "us-east-2",
  "us-west-2",
] as const

export class MissingCredentialsError extends Error {
  readonly code = "MISSING_CREDENTIALS"
  readonly status = 503

  constructor(
    message = "未配置 AWS_ACCESS_KEY_ID 或 AWS_SECRET_ACCESS_KEY 环境变量"
  ) {
    super(message)
    this.name = "MissingCredentialsError"
  }
}

export class LightsailApiError extends Error {
  readonly status: number
  readonly awsCode: string

  constructor(message: string, status = 502, awsCode = "LIGHTSAIL_API_ERROR") {
    super(message)
    this.name = "LightsailApiError"
    this.status = status
    this.awsCode = awsCode
  }
}

export function isValidRegion(region: string): boolean {
  return REGION_PATTERN.test(region)
}

export function isValidInstanceName(name: string): boolean {
  return name.length > 0 && name.length <= 255 && INSTANCE_NAME_PATTERN.test(name)
}

function getRuntimeEnvVar(key: string): string | undefined {
  try {
    const { env } = getCloudflareContext()
    const value = (env as Record<string, unknown>)[key]
    if (typeof value === "string" && value.trim()) {
      return value.trim()
    }
  } catch {
    // Fallback to process.env outside Cloudflare request context
  }

  const fallback = process.env[key]
  return typeof fallback === "string" && fallback.trim() ? fallback.trim() : undefined
}

function getAwsClient(): AwsClient {
  const accessKeyId = getRuntimeEnvVar("AWS_ACCESS_KEY_ID")
  const secretAccessKey = getRuntimeEnvVar("AWS_SECRET_ACCESS_KEY")

  if (!accessKeyId || !secretAccessKey) {
    throw new MissingCredentialsError()
  }

  return new AwsClient({
    accessKeyId,
    secretAccessKey,
    service: "lightsail",
  })
}

async function lightsailRequest<T>(
  region: string,
  action: string,
  body: Record<string, unknown> = {},
  timeoutMs = 10000,
  awsClient?: AwsClient
): Promise<T> {
  if (!isValidRegion(region)) {
    throw new LightsailApiError(`无效的 AWS 区域格式: ${region}`, 400, "INVALID_REGION")
  }

  const aws = awsClient ?? getAwsClient()
  const endpoint = `https://lightsail.${region}.amazonaws.com/`

  let response: Response
  try {
    response = await aws.fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-amz-json-1.1",
        "X-Amz-Target": `Lightsail_20161128.${action}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      throw new LightsailApiError(
        `Lightsail ${action} 请求超时 (${timeoutMs}ms)`,
        504,
        "REQUEST_TIMEOUT"
      )
    }
    throw new LightsailApiError(
      `Lightsail ${action} 网络请求失败: ${err instanceof Error ? err.message : String(err)}`,
      502,
      "NETWORK_ERROR"
    )
  }

  const rawText = await response.text()
  let parsed: Record<string, unknown> = {}
  if (rawText) {
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>
    } catch {
      if (!response.ok) {
        throw new LightsailApiError(
          `Lightsail API 返回非 JSON 错误 (${response.status}): ${rawText.slice(0, 200)}`,
          response.status
        )
      }
    }
  }

  if (!response.ok) {
    const rawType =
      (typeof parsed.__type === "string" && parsed.__type) ||
      (typeof parsed.code === "string" && parsed.code) ||
      "LIGHTSAIL_API_ERROR"
    const awsCode = rawType.includes("#") ? rawType.split("#").pop()! : rawType
    const message =
      (typeof parsed.message === "string" && parsed.message) ||
      (typeof parsed.Message === "string" && parsed.Message) ||
      `Lightsail ${action} 请求失败 (${response.status})`

    const mappedStatus =
      awsCode === "NotFoundException"
        ? 404
        : awsCode === "InvalidInputException"
          ? 400
          : awsCode === "UnrecognizedClientException" ||
              awsCode === "InvalidSignatureException" ||
              awsCode === "AccessDeniedException"
            ? 403
            : response.status >= 400
              ? response.status
              : 502

    throw new LightsailApiError(message, mappedStatus, awsCode)
  }

  return parsed as T
}

interface RawLightsailRegion {
  name?: string
}

interface RawLightsailPort {
  fromPort?: number
  toPort?: number
  protocol?: string
  cidrs?: string[]
}

interface RawLightsailDisk {
  sizeInGb?: number
  isSystemDisk?: boolean
}

interface RawLightsailInstance {
  name?: string
  arn?: string
  location?: {
    regionName?: string
    availabilityZone?: string
  }
  state?: {
    name?: string
    code?: number
  }
  publicIpAddress?: string
  privateIpAddress?: string
  ipv6Addresses?: string[]
  isStaticIp?: boolean
  ipAddressType?: string
  blueprintId?: string
  blueprintName?: string
  bundleId?: string
  username?: string
  createdAt?: number | string
  hardware?: {
    cpuCount?: number
    ramSizeInGb?: number
    disks?: RawLightsailDisk[]
  }
  networking?: {
    monthlyTransfer?: {
      gbPerMonthAllocated?: number
    }
    ports?: RawLightsailPort[]
  }
}

function normalizeCreatedAt(value: number | string | undefined): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value
    return new Date(ms).toISOString()
  }
  if (typeof value === "string" && value.trim()) {
    const numeric = Number(value)
    if (!Number.isNaN(numeric)) {
      const ms = numeric < 1e12 ? numeric * 1000 : numeric
      return new Date(ms).toISOString()
    }
    const parsed = Date.parse(value)
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString()
    }
  }
  return null
}

function normalizeInstance(
  raw: RawLightsailInstance,
  fallbackRegion: string
): LightsailInstanceSummary {
  const disks = raw.hardware?.disks ?? []
  const systemDisk = disks.find((d) => d.isSystemDisk) ?? disks[0]
  const ports: LightsailPortInfo[] = (raw.networking?.ports ?? []).map((p) => ({
    fromPort: p.fromPort ?? 0,
    toPort: p.toPort ?? 0,
    protocol: p.protocol ?? "tcp",
    cidrs: Array.isArray(p.cidrs) ? p.cidrs : [],
  }))

  const region = raw.location?.regionName ?? fallbackRegion

  return {
    name: raw.name ?? "unknown",
    arn: raw.arn,
    region,
    availabilityZone: raw.location?.availabilityZone ?? region,
    state: raw.state?.name ?? "unknown",
    stateCode: raw.state?.code,
    publicIpAddress: raw.publicIpAddress ?? null,
    privateIpAddress: raw.privateIpAddress ?? null,
    ipv6Addresses: Array.isArray(raw.ipv6Addresses) ? raw.ipv6Addresses : [],
    isStaticIp: Boolean(raw.isStaticIp),
    ipAddressType: raw.ipAddressType,
    blueprintId: raw.blueprintId ?? "",
    blueprintName: raw.blueprintName ?? raw.blueprintId ?? "Unknown OS",
    bundleId: raw.bundleId ?? "unknown",
    username: raw.username ?? null,
    createdAt: normalizeCreatedAt(raw.createdAt),
    hardware: {
      cpuCount: raw.hardware?.cpuCount ?? 0,
      ramSizeInGb: raw.hardware?.ramSizeInGb ?? 0,
      diskSizeInGb: systemDisk?.sizeInGb ?? 0,
    },
    monthlyTransferGb: raw.networking?.monthlyTransfer?.gbPerMonthAllocated ?? null,
    ports,
  }
}

export async function getLightsailRegions(awsClient?: AwsClient): Promise<string[]> {
  const configuredRegion = getRuntimeEnvVar("LIGHTSAIL_DEFAULT_REGION")
  const defaultRegion =
    configuredRegion && isValidRegion(configuredRegion) ? configuredRegion : "us-east-1"

  try {
    const res = await lightsailRequest<{ regions?: RawLightsailRegion[] }>(
      defaultRegion,
      "GetRegions",
      {
        includeAvailabilityZones: false,
        includeRelationalDatabaseAvailabilityZones: false,
      },
      8000,
      awsClient
    )

    const names = (res.regions ?? [])
      .map((r) => r.name)
      .filter((name): name is string => Boolean(name && isValidRegion(name)))
      .sort()

    return names.length > 0 ? names : [...FALLBACK_LIGHTSAIL_REGIONS]
  } catch (err) {
    if (
      err instanceof MissingCredentialsError ||
      (err instanceof LightsailApiError && err.status === 403)
    ) {
      throw err
    }
    return [...FALLBACK_LIGHTSAIL_REGIONS]
  }
}

export async function discoverFirstInstance(): Promise<DiscoverResponse> {
  const startedAt = Date.now()
  const awsClient = getAwsClient()
  const regions = await getLightsailRegions(awsClient)

  const results = await Promise.allSettled(
    regions.map(async (region) => {
      const res = await lightsailRequest<{ instances?: RawLightsailInstance[] }>(
        region,
        "GetInstances",
        {},
        8000,
        awsClient
      )
      return {
        region,
        instances: res.instances ?? [],
      }
    })
  )

  const failedRegions: string[] = []
  let firstInstance: LightsailInstanceSummary | null = null
  let succeededCount = 0
  let firstAuthError: LightsailApiError | null = null

  for (let i = 0; i < results.length; i++) {
    const region = regions[i]
    const outcome = results[i]

    if (outcome.status === "rejected") {
      if (outcome.reason instanceof MissingCredentialsError) {
        throw outcome.reason
      }
      if (
        outcome.reason instanceof LightsailApiError &&
        outcome.reason.status === 403 &&
        !firstAuthError
      ) {
        firstAuthError = outcome.reason
      }
      failedRegions.push(region)
      continue
    }

    succeededCount++

    if (!firstInstance && outcome.value.instances.length > 0) {
      const sorted = [...outcome.value.instances].sort((a, b) => {
        const aTime = normalizeCreatedAt(a.createdAt) ?? ""
        const bTime = normalizeCreatedAt(b.createdAt) ?? ""
        if (aTime !== bTime) return aTime.localeCompare(bTime)
        return (a.name ?? "").localeCompare(b.name ?? "")
      })
      firstInstance = normalizeInstance(sorted[0], region)
    }
  }

  if (succeededCount === 0 && firstAuthError) {
    throw firstAuthError
  }

  return {
    instance: firstInstance,
    scannedRegions: regions.length,
    failedRegions,
    durationMs: Date.now() - startedAt,
  }
}

export async function getInstance(
  region: string,
  instanceName: string
): Promise<LightsailInstanceSummary> {
  if (!isValidInstanceName(instanceName)) {
    throw new LightsailApiError("无效的实例名称", 400, "INVALID_INSTANCE_NAME")
  }

  const res = await lightsailRequest<{ instance?: RawLightsailInstance }>(
    region,
    "GetInstance",
    { instanceName }
  )

  if (!res.instance) {
    throw new LightsailApiError(`未找到实例: ${instanceName}`, 404, "NotFoundException")
  }

  return normalizeInstance(res.instance, region)
}

export async function executeInstanceAction(
  region: string,
  instanceName: string,
  action: LightsailAction
): Promise<{ operations: unknown[] }> {
  if (!isValidInstanceName(instanceName)) {
    throw new LightsailApiError("无效的实例名称", 400, "INVALID_INSTANCE_NAME")
  }

  const targetAction =
    action === "stop"
      ? "StopInstance"
      : action === "start"
        ? "StartInstance"
        : "RebootInstance"

  const res = await lightsailRequest<{ operations?: unknown[] }>(region, targetAction, {
    instanceName,
  })

  return {
    operations: res.operations ?? [],
  }
}
