package main

// Temperature parsers: hwmon selection over a fixture tree and pmset
// thermal parsing. Mirrors lib/memory.ts parseHwmonSensors /
// parsePmsetTherm (pinned in test/attribution-dashboard.test.mjs).

import (
	"os"
	"path/filepath"
	"testing"
)

func writeHwmonDevice(t *testing.T, root, dir, name string, sensors map[int][2]string) {
	t.Helper()
	d := filepath.Join(root, dir)
	if err := os.MkdirAll(d, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(d, "name"), []byte(name+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for i, s := range sensors {
		if s[0] != "" {
			if err := os.WriteFile(filepath.Join(d, "temp"+itoa(i)+"_label"), []byte(s[0]+"\n"), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		if err := os.WriteFile(filepath.Join(d, "temp"+itoa(i)+"_input"), []byte(s[1]+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func itoa(i int) string {
	if i < 10 {
		return string(rune('0' + i))
	}
	return string(rune('0'+i/10)) + string(rune('0'+i%10))
}

func TestReadHwmonTempPrefersK10tempTctl(t *testing.T) {
	root := t.TempDir()
	// coretemp sorts first by directory but k10temp Tctl must win.
	writeHwmonDevice(t, root, "hwmon0", "coretemp", map[int][2]string{1: {"Package id 0", "55000"}})
	writeHwmonDevice(t, root, "hwmon1", "k10temp", map[int][2]string{
		1: {"Tctl", "66300"},
		2: {"Tdie", "60000"},
	})
	writeHwmonDevice(t, root, "hwmon2", "amdgpu", map[int][2]string{1: {"edge", "50000"}})
	writeHwmonDevice(t, root, "hwmon3", "nvme", map[int][2]string{1: {"Composite", "31850"}})

	got := readHwmonTemp(root)
	if got.CpuCelsius == nil || *got.CpuCelsius != 66.3 {
		t.Fatalf("cpuCelsius = %v, want 66.3", got.CpuCelsius)
	}
	if got.GpuCelsius == nil || *got.GpuCelsius != 50.0 {
		t.Fatalf("gpuCelsius = %v, want 50.0", got.GpuCelsius)
	}
	if got.Source == nil || *got.Source != "k10temp Tctl" {
		t.Fatalf("source = %v, want k10temp Tctl", got.Source)
	}
}

func TestReadHwmonTempFallbackAndNulls(t *testing.T) {
	root := t.TempDir()
	writeHwmonDevice(t, root, "hwmon0", "coretemp", map[int][2]string{1: {"Core 0", "48000"}})
	got := readHwmonTemp(root)
	if got.CpuCelsius == nil || *got.CpuCelsius != 48.0 {
		t.Fatalf("fallback cpuCelsius = %v, want 48.0", got.CpuCelsius)
	}
	if got.Source == nil || *got.Source != "coretemp Core 0" {
		t.Fatalf("fallback source = %v, want coretemp Core 0", got.Source)
	}

	empty := t.TempDir()
	writeHwmonDevice(t, empty, "hwmon0", "nvme", map[int][2]string{1: {"Composite", "31000"}})
	nul := readHwmonTemp(empty)
	if nul.CpuCelsius != nil || nul.GpuCelsius != nil || nul.Source != nil {
		t.Fatalf("no-cpu-sensor temp = %+v, want all null", nul)
	}
	missing := readHwmonTemp(filepath.Join(empty, "nope"))
	if missing.CpuCelsius != nil || missing.Source != nil {
		t.Fatalf("missing root temp = %+v, want nulls", missing)
	}
}

func TestParsePmsetTherm(t *testing.T) {
	got := parsePmsetTherm("Note: ...\nThermal Pressure: nominal\nCPU_Speed_Limit: 100\n")
	if got.CpuCelsius != nil || got.GpuCelsius != nil {
		t.Fatalf("darwin cpu/gpu = %v/%v, want nulls", got.CpuCelsius, got.GpuCelsius)
	}
	if got.Source == nil || *got.Source != "pmset" {
		t.Fatalf("source = %v, want pmset", got.Source)
	}
	if got.ThermalPressure == nil || *got.ThermalPressure != "nominal" {
		t.Fatalf("thermalPressure = %v, want nominal", got.ThermalPressure)
	}
	if got.CpuSpeedLimitPercent == nil || *got.CpuSpeedLimitPercent != 100 {
		t.Fatalf("cpuSpeedLimitPercent = %v, want 100", got.CpuSpeedLimitPercent)
	}

	// Healthy Mac that never recorded a warning: pmset prints only the
	// three Note lines. Thermal is nominal, speed stays unknown (null).
	healthy := parsePmsetTherm("Note: No thermal warning level has been recorded\n" +
		"Note: No performance warning level has been recorded\n" +
		"Note: No CPU power status has been recorded\n")
	if healthy.ThermalPressure == nil || *healthy.ThermalPressure != "nominal" {
		t.Fatalf("healthy thermalPressure = %v, want nominal", healthy.ThermalPressure)
	}
	if healthy.CpuSpeedLimitPercent != nil {
		t.Fatalf("healthy cpuSpeedLimitPercent = %v, want null (unknown, not invented)", *healthy.CpuSpeedLimitPercent)
	}
	if healthy.Source == nil || *healthy.Source != "pmset" {
		t.Fatalf("healthy source = %v, want pmset", healthy.Source)
	}

	warning := parsePmsetTherm("Thermal Pressure: fair\nCPU_Speed_Limit: 85\n")
	if warning.ThermalPressure == nil || *warning.ThermalPressure != "fair" {
		t.Fatalf("warning thermalPressure = %v, want fair", warning.ThermalPressure)
	}
	if warning.CpuSpeedLimitPercent == nil || *warning.CpuSpeedLimitPercent != 85 {
		t.Fatalf("warning cpuSpeedLimitPercent = %v, want 85", warning.CpuSpeedLimitPercent)
	}

	garbage := parsePmsetTherm("something else entirely")
	if garbage.ThermalPressure != nil || garbage.CpuSpeedLimitPercent != nil {
		t.Fatalf("garbage pmset = %+v, want null pressure/speed", garbage)
	}
	if garbage.Source == nil || *garbage.Source != "pmset" {
		t.Fatalf("garbage source = %v, want pmset", garbage.Source)
	}
}
