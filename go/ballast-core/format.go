package main

import "fmt"

// formatBytes mirrors lib/format.ts formatBytes (1024-based, digits by unit/range).
func formatBytes(b float64) string {
	if b != b { // NaN guard, mirrors Number.isFinite check in format.ts
		return "-"
	}
	units := []string{"B", "KB", "MB", "GB", "TB"}
	neg := b < 0
	v := b
	if neg {
		v = -v
	}
	unit := 0
	for v >= 1024 && unit < len(units)-1 {
		v /= 1024
		unit++
	}
	digits := 0
	if unit == 0 || v >= 100 {
		digits = 0
	} else if v >= 10 {
		digits = 1
	} else {
		digits = 2
	}
	sign := ""
	if neg {
		sign = "-"
	}
	return fmt.Sprintf("%s%s %s", sign, formatFixed(v, digits), units[unit])
}

func formatFixed(v float64, digits int) string {
	return fmt.Sprintf("%.*f", digits, v)
}

// formatPercent mirrors lib/format.ts formatPercent.
func formatPercent(fraction float64, digits int) string {
	if fraction != fraction {
		return "-"
	}
	return fmt.Sprintf("%.*f%%", digits, fraction*100)
}

// formatRate mirrors lib/format.ts formatRate (bytes/sec -> "X/min", 0 stays "0").
func formatRate(bytesPerSecond float64) string {
	if bytesPerSecond != bytesPerSecond || bytesPerSecond <= 0 {
		return "0"
	}
	return formatBytes(bytesPerSecond*60) + "/min"
}
