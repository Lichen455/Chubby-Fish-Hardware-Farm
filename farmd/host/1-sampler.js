// 1 · 采样器 sampler:系统负载(powershell → 纯数值)。只产数据,不碰 HTTP。
// 注:runCollected 依赖 subprocess 与 ws;结果写入 state.system / networkKBs / busyWindow。

const PS_SYSTEM = [
  '$os=Get-CimInstance Win32_OperatingSystem;',
  '$cpu = $null;',
  'try { $t = Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor | Where-Object Name -eq "_Total"; $cpu = [math]::Round(($t | Select-Object -First 1).PercentProcessorTime,1) } catch { $cpu = $null };',
  'if($cpu -eq $null){ $cpu = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average };',
  '$mt=$os.TotalVisibleMemorySize; $mf=$os.FreePhysicalMemory;',
  '$mem = if($mt){[math]::Round(100*($mt-$mf)/$mt,1)}else{0};',
  '$disk=Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk;',
  '$read=($disk|Measure-Object -Property DiskReadBytesPersec -Sum).Sum;',
  '$write=($disk|Measure-Object -Property DiskWriteBytesPersec -Sum).Sum;',
  '$net=Get-NetAdapterStatistics; $nb=(($net|Measure-Object -Property ReceivedBytes -Sum).Sum)+(($net|Measure-Object -Property SentBytes -Sum).Sum);',
  '[pscustomobject]@{cpu=if($cpu){$cpu}else{0};mem=$mem;mt=$mt;mf=$mf;read=if($read){[math]::Round($read,0)}else{0};write=if($write){[math]::Round($write,0)}else{0};nb=if($nb){$nb}else{0}}|ConvertTo-Json -Compress',
].join('\n')

const GPU_PS = [
  '$bs=[char]92; $eng=Get-Counter ($bs+"GPU Engine(*)"+$bs+"Utilization Percentage");',
  '$rows=@(); foreach($s in $eng.CounterSamples){ if($s.InstanceName -match "_luid_(0x[0-9a-f]+)_(0x[0-9a-f]+)_phys_(.*)_engtype_(.*)$"){ $rows += [pscustomobject]@{ luid=$matches[1]+"_"+$matches[2]; type=$matches[4].Trim(); v=[math]::Round($s.CookedValue) } }; }',
  '$g = $rows | Group-Object luid | ForEach-Object { $t=@($_.Group | ForEach-Object {$_.type} | Where-Object {$_} | Select-Object -Unique); [pscustomobject]@{ luid=$_.Name; util=($_.Group|Measure-Object v -Maximum).Maximum; typesCount=$_.Group.Count; hasGdi=($t -contains "gdi render") } };',
  '$c = @(Get-CimInstance Win32_VideoController | Where-Object {$_.AdapterRAM -gt 0} | Select-Object Name,AdapterRAM | Sort-Object AdapterRAM -Descending);',
  '$phys=@($g | Where-Object {$_.typesCount -gt 1}); $disp=@($phys | Where-Object {$_.hasGdi}); $dd=@($phys | Where-Object {-not $_.hasGdi});',
  '$cA=@($c | Sort-Object AdapterRAM); $dispName=if($disp.Count){$cA[0].Name}else{""}; $ddName=if($dd.Count){$c[0].Name}else{""};',
  '[pscustomobject]@{ igpu=if($disp.Count){$disp[0].util}else{$null}; dgpu=if($dd.Count){$dd[0].util}else{$null}; igpuName=$dispName; dgpuName=$ddName } | ConvertTo-Json -Compress',
].join('\n')

async function runCollected(argv) {
  const handle = subprocess.spawn({ argv, cwd: ws, stdio: { stdin: 'ignore', stdout: { maxBytes: 8192 }, stderr: { maxBytes: 4096 } }, graceMs: 5000 })
  const o = await handle.done
  const out = handle.collected.stdout ? handle.collected.stdout.readFrom(0).text : ''
  return { outcome: o, text: out.trim() }
}

async function sampleSystem() {
  if (!ws) return
  try {
    const exe = await subprocess.resolveExecutable('powershell')
    const res = await runCollected([exe, '-NoProfile', '-NonInteractive', '-Command', PS_SYSTEM])
    if (res.outcome.exitCode === 0 && res.text) {
      let p = null
      try { p = JSON.parse(res.text) } catch (e) { /* ignore */ }
      if (p) {
        const rawCpu = Number(p.cpu) || 0
        const rawMem = Number(p.mem) || 0
        smoothCpu = (smoothCpu == null) ? rawCpu : (smoothCpu * 0.5 + rawCpu * 0.5)
        smoothMem = (smoothMem == null) ? rawMem : (smoothMem * 0.6 + rawMem * 0.4)
        state.system.cpu = Math.round(smoothCpu)
        state.system.mem = Math.round(smoothMem * 10) / 10
        state.system.memTotal = Number(p.mt) || 0
        state.system.memFree = Number(p.mf) || 0
        state.system.diskRead = Number(p.read) || 0
        state.system.diskWrite = Number(p.write) || 0
        state.system.sampledAt = Date.now()
        state.system.note = ''
        const nb = Number(p.nb) || 0
        const now2 = Date.now()
        if (netPrevBytes && netPrevTime) {
          const dt = (now2 - netPrevTime) / 1000
          networkKBs = dt > 0 ? Math.max(0, (nb - netPrevBytes) / 1024 / dt) : 0
          pushBusySample(networkKBs > BUSY_TH)
        }
        netPrevBytes = nb
        netPrevTime = now2
      }
    } else {
      state.system.note = 'powershell sample failed: ' + (res.outcome.exitCode || '')
    }
  } catch (e) {
    state.system.note = 'sample error: ' + String((e && e.message) || e)
  }
}

let gpuProbe = 0
async function sampleGpu() {
  if (!ws || gpuProbe === 2) return
  try {
    const exe = await subprocess.resolveExecutable('powershell')
    const res = await runCollected([exe, '-NoProfile', '-NonInteractive', '-Command', GPU_PS])
    if (res.outcome.exitCode === 0 && res.text) {
      let p = null
      try { p = JSON.parse(res.text) } catch (e) { /* ignore */ }
      if (p) {
        state.system.igpu = (p.igpu == null) ? null : Math.round(p.igpu)
        state.system.dgpu = (p.dgpu == null) ? null : Math.round(p.dgpu)
        state.system.igpuName = p.igpuName || ''
        state.system.dgpuName = p.dgpuName || ''
        state.system.gpuAvail = (p.igpu != null) || (p.dgpu != null)
        gpuProbe = 1
      } else { state.system.gpuAvail = false; gpuProbe = 2 }
    } else { state.system.gpuAvail = false; gpuProbe = 2 }
  } catch (e) { state.system.gpuAvail = false; gpuProbe = 2 }
}
