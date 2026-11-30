export type LightsailAction = "stop" | "start" | "reboot"

export interface LightsailPortInfo {
  fromPort: number
  toPort: number
  protocol: string
  cidrs: string[]
}

export interface LightsailInstanceSummary {
  name: string
  arn?: string
  region: string
  availabilityZone: string
  state: string
  stateCode?: number
  publicIpAddress: string | null
  privateIpAddress: string | null
  ipv6Addresses: string[]
  isStaticIp: boolean
  ipAddressType?: string
  blueprintId: string
  blueprintName: string
  bundleId: string
  username: string | null
  createdAt: string | null
  hardware: {
    cpuCount: number
    ramSizeInGb: number
    diskSizeInGb: number
  }
  monthlyTransferGb: number | null
  ports: LightsailPortInfo[]
}

export interface DiscoverResponse {
  instance: LightsailInstanceSummary | null
  scannedRegions: number
  failedRegions: string[]
  durationMs: number
}

export interface IpHistoryRecord {
  id: string
  timestamp: string
  region: string
  instanceName: string
  oldIp: string | null
  newIp: string
  durationMs: number
}
