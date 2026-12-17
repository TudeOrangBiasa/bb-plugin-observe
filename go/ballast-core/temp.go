package main

// Temperature / thermal sampling (mirrors lib/memory.ts temp parsers).
//
// Linux: hwmon sensors under a root dir (default /sys/class/hwmon).
// Millidegrees / 1000. Prefer k10temp "Tctl"; else the first sensor whose
// label matches package|core|tctl on coretemp/k10temp; GPU from amdgpu
// "edge". No sensor yields nulls with no source.
//
// Darwin: no unprivileged Celsius sensor on Apple Silicon, so
// `pmset -g therm` thermal pressure level and CPU speed limit stand in.
// Unparseable output degrades to nulls, never an error.

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// TempSample is the additive `temp` field of the Go sample JSON. Pointer
// fields so absent values encode as null (contract: number|string|null).
type TempSample struct {
	CpuCelsius           *float64 `json:"cpuCelsius"`
	GpuCelsius           *float64 `json:"gpuCelsius"`
	Source               *string  `json:"source"`
	ThermalPressure      *string  `json:"thermalPressure,omitempty"`
	CpuSpeedLimitPercent *float64 `json:"cpuSpeedLimitPercent,omitempty"`
}

func noTemp() TempSample {
	return TempSample{CpuCelsius: nil, GpuCelsius: nil, Source: nil}
}

type hwmonSensor struct {
	label string
	milli int64
}

type hwmonDevice struct {
	name    string
	sensors []hwmonSensor
}

var pkgCoreLabelRe = regexp.MustCompile(`(?i)package|core|tctl`)

// selectHwmonTemp applies the CPU/GPU selection rules over read devices,
// in device order. Pure; readHwmonTemp does the filesystem work.
func selectHwmonTemp(devices []hwmonDevice) TempSample {
	var cpu *float64
	var cpuSource *string
	var gpu *float64
	sourceFor := func(dev hwmonDevice, s hwmonSensor) string {
		if s.label == "" {
			return dev.name
		}
		return dev.name + " " + s.label
	}
	mkSource := func(s string) *string { return &s }
	for _, dev := range devices {
		for _, s := range dev.sensors {
			c := float64(s.milli) / 1000.0
			if dev.name == "amdgpu" && s.label == "edge" && gpu == nil {
				v := c
				gpu = &v
			}
			if dev.name == "k10temp" && s.label == "Tctl" {
				v := c
				cpu = &v
				src := sourceFor(dev, s)
				cpuSource = mkSource(src)
			}
		}
	}
	if cpu == nil {
	outer:
		for _, dev := range devices {
			if dev.name != "coretemp" && dev.name != "k10temp" {
				continue
			}
			for _, s := range dev.sensors {
				if pkgCoreLabelRe.MatchString(s.label) {
					v := float64(s.milli) / 1000.0
					cpu = &v
					src := sourceFor(dev, s)
					cpuSource = mkSource(src)
					break outer
				}
			}
		}
	}
	return TempSample{CpuCelsius: cpu, GpuCelsius: gpu, Source: cpuSource}
}

// readHwmonTemp reads every hwmon* device under root. Any read failure
// skips that device/sensor; a missing root yields the null temp.
func readHwmonTemp(root string) TempSample {
	entries, err := os.ReadDir(root)
	if err != nil {
		return noTemp()
	}
	names := []string{}
	for _, e := range entries {
		// /sys/class/hwmon/hwmon* are symlinks to device dirs; DirEntry.IsDir
		// is false for them, so filter by name and let the name read below
		// (which follows symlinks) skip anything that is not a device.
		if strings.HasPrefix(e.Name(), "hwmon") {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	devices := []hwmonDevice{}
	for _, entry := range names {
		dir := filepath.Join(root, entry)
		nameBytes, err := os.ReadFile(filepath.Join(dir, "name"))
		if err != nil {
			continue
		}
		dev := hwmonDevice{name: strings.TrimSpace(string(nameBytes))}
		for i := 1; i <= 16; i++ {
			raw, err := os.ReadFile(filepath.Join(dir, "temp"+strconv.Itoa(i)+"_input"))
			if err != nil {
				continue
			}
			milli, err := strconv.ParseInt(strings.TrimSpace(string(raw)), 10, 64)
			if err != nil {
				continue
			}
			label := ""
			if lb, err := os.ReadFile(filepath.Join(dir, "temp"+strconv.Itoa(i)+"_label")); err == nil {
				label = strings.TrimSpace(string(lb))
			}
			dev.sensors = append(dev.sensors, hwmonSensor{label: label, milli: milli})
		}
		devices = append(devices, dev)
	}
	return selectHwmonTemp(devices)
}

var (
	thermalPressureRe = regexp.MustCompile(`Thermal Pressure:\s*(\S+)`)
	cpuSpeedLimitRe   = regexp.MustCompile(`CPU_Speed_Limit:\s*([\d.]+)`)
	// Healthy Macs that never recorded a warning print Note lines instead
	// of the Thermal Pressure/CPU_Speed_Limit lines. No thermal warning
	// recorded means nominal; no performance warning recorded leaves the
	// speed limit unknown (null, never invented as 100).
	noThermalWarningRe = regexp.MustCompile(`No thermal warning level has been recorded`)
)

// parsePmsetTherm parses `pmset -g therm` output. Shape mismatches
// degrade to null pressure/speed with source "pmset"; never an error.
func parsePmsetTherm(text string) TempSample {
	out := TempSample{Source: strPtr("pmset")}
	if m := thermalPressureRe.FindStringSubmatch(text); m != nil {
		out.ThermalPressure = &m[1]
	} else if noThermalWarningRe.MatchString(text) {
		out.ThermalPressure = strPtr("nominal")
	}
	if m := cpuSpeedLimitRe.FindStringSubmatch(text); m != nil {
		if v, err := strconv.ParseFloat(m[1], 64); err == nil {
			out.CpuSpeedLimitPercent = &v
		}
	}
	return out
}

func strPtr(s string) *string { return &s }
