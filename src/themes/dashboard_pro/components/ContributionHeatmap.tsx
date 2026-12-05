import { useMemo, useRef, useState } from 'react';
import { toPng } from 'html-to-image';
import type { Activity, SportFilter } from '@/types';
import {
  getAvailableYears,
  formatDistance,
  parseMovingTime,
  formatPace,
} from '@/hooks/useActivities';
import { useLocale } from '@/hooks/useLocale';
import { ChipScrollRow } from './ChipScrollRow';

interface HeatmapProps {
  activities: Activity[];
  /**
   * Year to open on. The heatmap then owns its year from here on: it is
   * deliberately NOT kept in sync with the log / stats filter, so flipping one
   * does not move the other (and does not resize this card).
   */
  initialYear: number | null;
  filter: SportFilter;
  onSelectActivity?: (
    a: Activity | null,
    opts?: { keepYearFilter?: boolean }
  ) => void;
}

// Map any activity type to the 4 display categories
function toDisplayType(type: string): 'Run' | 'Ride' | 'Hike' | 'Training' {
  if (type === 'Run') return 'Run';
  if (type === 'Ride') return 'Ride';
  if (type === 'Hike') return 'Hike';
  return 'Training';
}

const EMPTY_CELL = 'var(--color-cell, var(--color-sunken))';

function accentScale(accent: string): string[] {
  return [
    `color-mix(in srgb, ${accent} 25%, var(--color-sunken))`,
    `color-mix(in srgb, ${accent} 50%, var(--color-sunken))`,
    `color-mix(in srgb, ${accent} 78%, var(--color-sunken))`,
    accent,
  ];
}

const TYPE_PALETTES: Record<string, string[]> = {
  Run: accentScale('var(--color-amber, var(--color-run))'),
  Ride: accentScale('#4f7ce0'),
  Hike: accentScale('#22c55e'),
  Training: accentScale('#ec4899'),
};

const FILTER_PALETTES: Record<string, string[]> = {
  all: accentScale('var(--color-accent)'),
  Run: TYPE_PALETTES.Run,
  Ride: TYPE_PALETTES.Ride,
  Hike: TYPE_PALETTES.Hike,
  Gym: accentScale('#c026d3'),
};

// Color for single-filter modes (intensity by global max)
function getColor(distance: number, max: number, filter: SportFilter): string {
  if (distance === 0) return EMPTY_CELL;
  const level = Math.ceil(Math.min(distance / max, 1) * 4);
  const palette = FILTER_PALETTES[filter] ?? FILTER_PALETTES.all;
  return palette[level - 1] ?? palette[0];
}

// Color for "all" mode: ratio is per-type (dayDist / typeMax)
function getColorAll(typeRatio: number, displayType: string): string {
  if (typeRatio === 0) return EMPTY_CELL;
  const level = Math.ceil(Math.min(typeRatio, 1) * 4);
  const palette = TYPE_PALETTES[displayType] ?? TYPE_PALETTES.Training;
  return palette[level - 1] ?? palette[0];
}

function typeLabel(type: string, locale: string): string {
  const map: Record<string, { zh: string; en: string }> = {
    Run: { zh: '跑步', en: 'Run' },
    Ride: { zh: '骑行', en: 'Ride' },
    Hike: { zh: '徒步', en: 'Hike' },
    Training: { zh: '训练', en: 'Training' },
    WeightTraining: { zh: '力量训练', en: 'Weight Training' },
    Workout: { zh: '综合训练', en: 'Workout' },
    StairStepper: { zh: '楼梯机', en: 'Stair Stepper' },
    WaterSport: { zh: '水上运动', en: 'Water Sport' },
  };
  return map[type]?.[locale as 'zh' | 'en'] ?? type;
}

// Dominant display type for a day (by distance; Training is fallback)
function dominantDisplayType(
  acts: Activity[]
): 'Run' | 'Ride' | 'Hike' | 'Training' {
  if (acts.length === 0) return 'Training';
  const sorted = [...acts].sort((a, b) => b.distance - a.distance);
  return toDisplayType(sorted[0].type);
}

function toSelectedYear(year: number | null): number | 'all' {
  return year === null ? 'all' : year;
}

function DistanceStatIcon() {
  return (
    <svg
      className="h-3.5 w-3.5"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <circle cx="6" cy="19" r="3" />
      <path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15" />
      <circle cx="18" cy="5" r="3" />
    </svg>
  );
}

/**
 * Build one calendar-year grid for the heatmap.
 *
 * Hoisted out of the component: it only reads its arguments, so keeping it
 * inline rebuilt the function on every render and made `yearData`'s memo
 * dependencies impossible to state honestly (`buildYearGrid` would change every
 * time). `isGym` / `isAll` used to be closure reads and are now explicit.
 */
function buildYearGrid(
  yr: number,
  acts: Activity[],
  isGym: boolean,
  isAll: boolean
) {
  const yearActivities = acts.filter(
    (a) => new Date(a.start_date_local).getFullYear() === yr
  );

  const totalDist = yearActivities.reduce((s, a) => s + a.distance, 0);
  const totalTime = yearActivities.reduce(
    (s, a) => s + parseMovingTime(a.moving_time),
    0
  );
  const runs = yearActivities.filter((a) => a.type === 'Run');
  // Average pace as distance-weighted mean speed (totalDistance / totalTime),
  // not an arithmetic mean of per-run speeds. M5 fix.
  const runDistance = runs.reduce((s, a) => s + a.distance, 0);
  const runTime = runs.reduce((s, a) => s + parseMovingTime(a.moving_time), 0);
  const avgPace = runTime > 0 && runDistance > 0 ? runDistance / runTime : 0;

  // Per-day totals
  const dayMap = new Map<string, number>();
  const dayTimeMap = new Map<string, number>(); // date → total seconds (for Training)
  const dayActivitiesMap = new Map<string, Activity[]>();
  for (const a of yearActivities) {
    const day = a.start_date_local.slice(0, 10);
    dayMap.set(
      day,
      (dayMap.get(day) || 0) + (isGym ? 1 : a.distance > 0 ? a.distance : 1)
    );
    dayTimeMap.set(
      day,
      (dayTimeMap.get(day) || 0) + parseMovingTime(a.moving_time)
    );
    const arr = dayActivitiesMap.get(day) || [];
    arr.push(a);
    dayActivitiesMap.set(day, arr);
  }

  // Per-type max (for "all" mode per-type intensity)
  // Training uses time (seconds), others use distance
  const typeMaxMap: Record<string, number> = {
    Run: 1,
    Ride: 1,
    Hike: 1,
    Training: 1,
  };
  if (isAll) {
    dayActivitiesMap.forEach((dayActs, day) => {
      const domType = dominantDisplayType(dayActs);
      const value =
        domType === 'Training'
          ? dayTimeMap.get(day) || 0
          : dayActs.reduce((s, a) => s + (a.distance > 0 ? a.distance : 0), 0);
      if (value > typeMaxMap[domType]) typeMaxMap[domType] = value;
    });
  }

  const maxVal = Math.max(...dayMap.values(), 1);

  const startDate = new Date(yr, 0, 1);
  const startDay = startDate.getDay();
  const grid: {
    date: string;
    distance: number;
    timeSecs: number;
    activities: Activity[];
    domType: string;
    typeRatio: number;
  }[][] = [];
  const monthPositions: { label: string; weekIdx: number }[] = [];
  let currentMonth = -1;
  const totalDays =
    Math.round(
      (new Date(yr, 11, 31).getTime() - startDate.getTime()) / 86400000
    ) + 1;

  for (let d = 0; d < totalDays; d++) {
    const date = new Date(yr, 0, 1 + d);
    const weekIdx = Math.floor((d + startDay) / 7);
    while (grid.length <= weekIdx) grid.push([]);
    const key = `${yr}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const dayActs = dayActivitiesMap.get(key) || [];
    const dist = dayMap.get(key) || 0;
    const domType = dominantDisplayType(dayActs);
    const typeValue =
      domType === 'Training'
        ? dayTimeMap.get(key) || 0
        : dayActs.reduce((s, a) => s + (a.distance > 0 ? a.distance : 0), 0);
    const typeRatio = typeValue / (typeMaxMap[domType] ?? 1);
    grid[weekIdx].push({
      date: key,
      distance: dist,
      timeSecs: dayTimeMap.get(key) || 0,
      activities: dayActs,
      domType,
      typeRatio,
    });
    if (date.getMonth() !== currentMonth) {
      currentMonth = date.getMonth();
      monthPositions.push({ label: `${currentMonth + 1}`, weekIdx });
    }
  }

  return {
    grid,
    max: maxVal,
    monthPositions,
    stats: {
      count: yearActivities.length,
      distance: totalDist,
      time: totalTime,
      pace: avgPace,
    },
  };
}

export function ContributionHeatmap({
  activities,
  initialYear,
  filter,
  onSelectActivity,
}: HeatmapProps) {
  const { t, locale } = useLocale();
  const allYears = getAvailableYears(activities);
  const [selectedYear, setSelectedYear] = useState<number | 'all'>(() =>
    toSelectedYear(initialYear)
  );
  // Intentionally NOT synced to the parent filter: the heatmap keeps whatever
  // year the user picked here, so switching the log's year does not resize this
  // card or move the rest of the page.
  const captureRef = useRef<HTMLDivElement>(null);
  const [exporting, setExporting] = useState(false);

  const isGym = false;
  const isAll = filter === 'all';

  const yearData = useMemo(() => {
    if (selectedYear === 'all') {
      return allYears.map((yr) => ({
        year: yr,
        ...buildYearGrid(yr, activities, isGym, isAll),
      }));
    }
    return [
      {
        year: selectedYear,
        ...buildYearGrid(selectedYear, activities, isGym, isAll),
      },
    ];
  }, [activities, selectedYear, allYears, isGym, isAll]);

  const dayLabels =
    locale === 'zh'
      ? ['', '一', '', '三', '', '五', '']
      : ['', 'M', '', 'W', '', 'F', ''];

  // Which display types are present this year
  const presentDisplayTypes = useMemo(() => {
    if (!isAll) return [];
    const yearToCheck = selectedYear === 'all' ? null : selectedYear;
    const types = new Set(
      activities
        .filter(
          (a) =>
            yearToCheck === null ||
            new Date(a.start_date_local).getFullYear() === yearToCheck
        )
        .map((a) => toDisplayType(a.type))
    );
    return (['Run', 'Training'] as const).filter((t) => types.has(t));
  }, [activities, selectedYear, isAll]);

  // Gym: monthly session breakdown
  const gymMonthlyData = useMemo(() => {
    if (!isGym || selectedYear === 'all') return [];
    return Array.from({ length: 12 }, (_, m) => {
      const monthActs = activities.filter((a) => {
        const d = new Date(a.start_date_local);
        return d.getFullYear() === selectedYear && d.getMonth() === m;
      });
      const byType = Object.fromEntries([] as [string, number][]);
      return { month: m, total: monthActs.length, byType };
    });
  }, [activities, selectedYear, isGym]);

  const gymTypeColors: Record<string, string> = {
    WeightTraining: 'var(--color-amber)',
    Workout: '#c026d3',
    StairStepper: '#4f7ce0',
    WaterSport: '#06b6d4',
  };

  const heatmapTitle =
    filter === 'Run'
      ? locale === 'zh'
        ? '跑步热力图'
        : 'Run Heatmap'
      : t('heatmapTitle');

  const handleSelectYear = (yr: number | 'all') => {
    setSelectedYear(yr);
  };

  const handleExport = async () => {
    if (!captureRef.current || exporting) return;
    setExporting(true);
    try {
      const el = captureRef.current;

      // Freeze animations
      el.classList.add('exporting');
      const prevOverflow = el.style.overflow;
      el.style.overflow = 'visible';

      // Wait a frame for styles to settle
      await new Promise((resolve) => requestAnimationFrame(resolve));

      const computedBg = getComputedStyle(el).backgroundColor;
      const dataUrl = await toPng(el, {
        backgroundColor:
          computedBg === 'rgba(0, 0, 0, 0)' || computedBg === 'transparent'
            ? '#ffffff'
            : computedBg,
        pixelRatio: 2,
        filter: (node) =>
          !(
            node instanceof HTMLElement &&
            node.hasAttribute('data-export-hidden')
          ),
        cacheBust: true,
      });

      // Restore
      el.classList.remove('exporting');
      el.style.overflow = prevOverflow;

      const link = document.createElement('a');
      link.download = `heatmap-${selectedYear === 'all' ? 'all' : selectedYear}.png`;
      link.href = dataUrl;
      link.click();
    } catch (err) {
      console.error('Export failed:', err);
    } finally {
      setExporting(false);
    }
  };

  // Aggregate stats for "all" mode
  const allStats = useMemo(() => {
    if (selectedYear !== 'all') return null;
    const count = yearData.reduce((s, d) => s + d.stats.count, 0);
    const distance = yearData.reduce((s, d) => s + d.stats.distance, 0);
    const time = yearData.reduce((s, d) => s + d.stats.time, 0);
    return { count, distance, time };
  }, [yearData, selectedYear]);

  return (
    <div ref={captureRef} className="card min-w-0 overflow-hidden p-5">
      <style>{`
        @keyframes fadeSlideIn {
          from { opacity: 0; transform: translateY(8px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @keyframes expandDown {
          from { opacity: 0; transform: scaleY(0.92) translateY(-8px); }
          to { opacity: 1; transform: scaleY(1) translateY(0); }
        }
        .heatmap-all-years {
          transform-origin: top center;
          animation: expandDown 0.38s cubic-bezier(0.16, 1, 0.3, 1) both;
        }
        .heatmap-year-row {
          animation: fadeSlideIn 0.32s ease-out both;
        }
        .exporting,
        .exporting *,
        .exporting *::before,
        .exporting *::after {
          animation: none !important;
          transition: none !important;
        }
      `}</style>

      {/* Header */}
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="shrink-0 text-lg font-semibold">{heatmapTitle}</h2>
        <div className="flex min-w-0 items-center gap-2">
          {/* Year tabs — ChipScrollRow: hidden bar + edge fades + desktop arrows */}
          <ChipScrollRow
            className="min-w-0 flex-1"
            contentClassName="gap-2"
            fadeFrom="var(--color-card)"
          >
            <button
              type="button"
              onClick={() => handleSelectYear('all')}
              className={`shrink-0 cursor-pointer rounded-full px-3 py-1 text-xs font-medium transition-all ${
                selectedYear === 'all'
                  ? 'bg-[var(--color-accent)] text-white'
                  : 'bg-[var(--color-sunken)] text-[var(--color-muted)] hover:text-[var(--color-text)]'
              }`}
            >
              {locale === 'zh' ? '全部' : 'All'}
            </button>
            {allYears.map((y) => (
              <button
                type="button"
                key={y}
                onClick={() => handleSelectYear(y)}
                className={`shrink-0 cursor-pointer rounded-full px-3 py-1 text-xs font-medium transition-all ${
                  selectedYear === y
                    ? 'bg-[var(--color-accent)] text-white'
                    : 'bg-[var(--color-sunken)] text-[var(--color-muted)] hover:text-[var(--color-text)]'
                }`}
              >
                {y}
              </button>
            ))}
          </ChipScrollRow>

          {/* Export button */}
          <button
            type="button"
            onClick={handleExport}
            disabled={exporting}
            data-export-hidden
            className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--color-muted)] transition-all hover:text-[var(--color-text)] disabled:cursor-not-allowed disabled:opacity-50"
            title={locale === 'zh' ? '导出图片' : 'Export as image'}
          >
            {exporting ? (
              <svg
                className="h-3.5 w-3.5 animate-spin"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                />
              </svg>
            ) : (
              <svg
                className="h-3.5 w-3.5"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
                />
              </svg>
            )}
          </button>
        </div>
      </div>

      {/*
        "All years" shows every year in full — the whole point of that mode is
        seeing the entire history at a glance, so it must not be capped or
        scrolled (an earlier max-height + overflow turned it into a small
        window that defeated the purpose). The card therefore does grow when
        switching from one year to all, which is the intended trade.
      */}
      <div
        className={
          selectedYear === 'all' ? 'heatmap-all-years space-y-8' : 'space-y-6'
        }
        key={String(selectedYear)}
      >
        {yearData.map(({ year: yr, grid, max, monthPositions, stats }, idx) => (
          <div
            key={yr}
            className="heatmap-year-row"
            style={{ animationDelay: `${idx * 60}ms` }}
          >
            {/* Year label when showing all */}
            {selectedYear === 'all' && (
              <div className="mb-2 flex items-center gap-2">
                <span className="text-xs font-semibold text-[var(--color-accent)]">
                  {yr}
                </span>
                <span className="text-xs text-[var(--color-muted)]">
                  {stats.count} {locale === 'zh' ? '次' : 'sessions'}
                  {!isGym && ` · ${formatDistance(stats.distance)} km`}
                </span>
              </div>
            )}
            <div className="flex w-full min-w-0">
              <div className="w-3 shrink-0" aria-hidden />
              {monthPositions.map((m, i) => {
                // Spread the 12 labels evenly across the fluid grid (dashboard_pro
                // uses flex columns, so equal flex replaces upstream's fixed px).
                return (
                  <div
                    key={i}
                    className="min-w-0 flex-1 truncate text-center text-[10px] text-[var(--color-muted)] sm:text-xs"
                  >
                    {locale === 'zh'
                      ? `${m.label}月`
                      : [
                          'Jan',
                          'Feb',
                          'Mar',
                          'Apr',
                          'May',
                          'Jun',
                          'Jul',
                          'Aug',
                          'Sep',
                          'Oct',
                          'Nov',
                          'Dec',
                        ][Number(m.label) - 1]}
                  </div>
                );
              })}
            </div>
            <div className="mt-1 flex w-full min-w-0 gap-px sm:gap-[2px] md:gap-[3px]">
              <div className="flex w-3 shrink-0 flex-col gap-px sm:gap-[2px] md:gap-[3px]">
                {dayLabels.map((d, i) => (
                  <div
                    key={i}
                    className="flex min-h-0 flex-1 items-center justify-center text-[8px] text-[var(--color-muted)] sm:text-[10px]"
                  >
                    {d}
                  </div>
                ))}
              </div>
              {grid.map((week, wi) => (
                <div
                  key={wi}
                  className="flex min-w-0 flex-1 flex-col gap-px sm:gap-[2px] md:gap-[3px]"
                >
                  {/* The first week may start mid-week; pad so days land on their weekday row */}
                  {wi === 0 &&
                    Array.from({ length: 7 - week.length }, (_, i) => (
                      <div
                        key={`pad-${i}`}
                        className="aspect-square min-h-0 w-full"
                        aria-hidden
                      />
                    ))}
                  {week.map((day, di) => {
                    const bgColor =
                      day.distance === 0
                        ? EMPTY_CELL
                        : isAll
                          ? getColorAll(day.typeRatio, day.domType)
                          : getColor(day.distance, max, filter);
                    const titleText =
                      day.activities.length === 0
                        ? day.date
                        : isGym
                          ? `${day.date}: ${day.distance} session(s)`
                          : day.domType === 'Training'
                            ? `${day.date}: ${Math.round(day.timeSecs / 60)}min`
                            : `${day.date}: ${(day.activities.reduce((s, a) => s + a.distance, 0) / 1000).toFixed(1)} km`;
                    return (
                      <div
                        key={di}
                        className="aspect-square min-h-0 w-full cursor-pointer rounded-[2px] transition-colors hover:ring-1 hover:ring-[var(--color-muted)]"
                        style={{ backgroundColor: bgColor }}
                        title={titleText}
                        onClick={() => {
                          if (day.activities.length > 0)
                            // Do not narrow「全部」to one year: the heatmap card
                            // would lose its multi-year rows and the page jumps.
                            onSelectActivity?.(day.activities[0], {
                              keepYearFilter: true,
                            });
                        }}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Legend */}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {isAll ? (
          presentDisplayTypes.map((tp) => (
            <span
              key={tp}
              className="flex items-center gap-1.5 text-[11px] text-[var(--color-muted)]"
            >
              <span className="flex gap-[2px]">
                {TYPE_PALETTES[tp].map((c, i) => (
                  <span
                    key={i}
                    className="inline-block h-2.5 w-2.5 rounded-[2px]"
                    style={{ backgroundColor: c }}
                  />
                ))}
              </span>
              {typeLabel(tp, locale)}
            </span>
          ))
        ) : (
          <>
            <span className="text-xs text-[var(--color-muted)]">
              {t('less')}
            </span>
            {[0.1, 0.35, 0.6, 0.82, 1].map((ratio, i) => (
              <div
                key={i}
                className="h-3 w-3 rounded-[2px]"
                style={{
                  backgroundColor: getColor(
                    ratio * (yearData[0]?.max || 1),
                    yearData[0]?.max || 1,
                    filter
                  ),
                }}
              />
            ))}
            <span className="text-xs text-[var(--color-muted)]">
              {t('more')}
            </span>
          </>
        )}
      </div>

      {/* Stats row */}
      {selectedYear === 'all'
        ? allStats && (
            <div className="mt-4 flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-[var(--color-border)] pt-4 text-sm text-[var(--color-muted)]">
              <span className="mr-auto text-xs text-[var(--color-muted)]">
                {locale === 'zh' ? '全部年份汇总' : 'All-time total'}
              </span>
              <span className="metric flex items-center gap-1">
                <svg
                  className="h-3.5 w-3.5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M13 10V3L4 14h7v7l9-11h-7z"
                  />
                </svg>
                {allStats.count} {locale === 'zh' ? '次' : 'sessions'}
              </span>
              <span className="metric flex items-center gap-1">
                <svg
                  className="h-3.5 w-3.5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
                {(allStats.time / 3600).toFixed(0)}h
              </span>
              {!isGym && (
                <span className="metric flex items-center gap-1">
                  <DistanceStatIcon />
                  {formatDistance(allStats.distance)} km
                </span>
              )}
            </div>
          )
        : yearData[0] && (
            <div className="mt-4 flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-[var(--color-border)] pt-4 text-sm text-[var(--color-muted)]">
              <span className="metric flex items-center gap-1">
                <svg
                  className="h-3.5 w-3.5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M13 10V3L4 14h7v7l9-11h-7z"
                  />
                </svg>
                {yearData[0].stats.count} {locale === 'zh' ? '次' : 'sessions'}
              </span>
              <span className="metric flex items-center gap-1">
                <svg
                  className="h-3.5 w-3.5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
                {(yearData[0].stats.time / 3600).toFixed(0)}h
              </span>
              {!isGym && (
                <span className="metric flex items-center gap-1">
                  <DistanceStatIcon />
                  {formatDistance(yearData[0].stats.distance)} km
                </span>
              )}
              {filter === 'Run' && yearData[0].stats.pace > 0 && (
                <span className="metric flex items-center gap-1">
                  <svg
                    className="h-3.5 w-3.5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z"
                    />
                  </svg>
                  {formatPace(yearData[0].stats.pace)}
                </span>
              )}
            </div>
          )}

      {/* Gym: monthly frequency bars */}
      {isGym && gymMonthlyData.length > 0 && (
        <div className="mt-4 border-t border-[var(--color-border)] pt-4">
          <p className="mb-3 text-xs text-[var(--color-muted)]">
            {locale === 'zh' ? '月度频次' : 'Monthly Frequency'}
          </p>
          <div className="flex items-end gap-1.5" style={{ height: '64px' }}>
            {gymMonthlyData.map((m) => {
              const maxMonthTotal = Math.max(
                ...gymMonthlyData.map((x) => x.total),
                1
              );
              const barH =
                m.total > 0
                  ? Math.max(Math.round((m.total / maxMonthTotal) * 52), 6)
                  : 0;
              return (
                <div
                  key={m.month}
                  className="group flex flex-1 flex-col items-center gap-1"
                >
                  <div
                    className="flex w-full items-end justify-center"
                    style={{ height: '52px' }}
                  >
                    {m.total > 0 && (
                      <div
                        className="relative w-full overflow-hidden rounded-t-sm"
                        style={{ height: `${barH}px` }}
                      >
                        {([] as string[])
                          .filter(
                            (t) => (m.byType as Record<string, number>)[t] > 0
                          )
                          .map((t) => {
                            const segPct =
                              ((m.byType as Record<string, number>)[t] /
                                m.total) *
                              100;
                            return (
                              <div
                                key={t}
                                className="w-full"
                                style={{
                                  height: `${segPct}%`,
                                  backgroundColor: gymTypeColors[t],
                                }}
                              />
                            );
                          })}
                        <span className="absolute -top-4 left-1/2 -translate-x-1/2 text-[8px] whitespace-nowrap text-[var(--color-accent)] opacity-0 transition-opacity group-hover:opacity-100">
                          {m.total}
                        </span>
                      </div>
                    )}
                  </div>
                  <span className="text-[9px] text-[var(--color-muted)]">
                    {
                      [
                        'J',
                        'F',
                        'M',
                        'A',
                        'M',
                        'J',
                        'J',
                        'A',
                        'S',
                        'O',
                        'N',
                        'D',
                      ][m.month]
                    }
                  </span>
                </div>
              );
            })}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-4">
            {([] as string[])
              .filter((t) => activities.some((a) => a.type === t))
              .map((t) => (
                <span
                  key={t}
                  className="flex items-center gap-1 text-[10px] text-[var(--color-muted)]"
                >
                  <span
                    className="inline-block h-2.5 w-2.5 rounded-sm"
                    style={{ backgroundColor: gymTypeColors[t] }}
                  />
                  {typeLabel(t, locale)}
                </span>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
