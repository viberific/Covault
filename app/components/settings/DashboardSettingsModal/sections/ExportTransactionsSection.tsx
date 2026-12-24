import { log } from '../../../../lib/observability/log';
import React, { useState, useMemo } from 'react';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { Transaction, BudgetCategory } from '../../../../types';
import { parseLocalDate, getLocalToday, toLocalIsoDay } from '../../../../lib/time/dateUtils';
import { transactionsToCsv, transactionsToExport } from '../../../../lib/transactions/csvExport';
import CalendarPicker from '../../../common/CalendarPicker';
import SettingsCard from '../../../common/SettingsCard';
import SectionHeader from '../../../common/SectionHeader';

interface ExportTransactionsSectionProps {
  transactions: Transaction[];
  budgets: BudgetCategory[];
}

const ExportTransactionsSection: React.FC<ExportTransactionsSectionProps> = ({
  transactions,
  budgets,
}) => {
  // Use local date — `new Date().toISOString()` returns the UTC date
  // which can be off by one day for users in negative-offset timezones
  // (e.g. America/Chicago after ~6 PM local). This made the default
  // export range end on "tomorrow" UTC while the user's local clock
  // still said "today".
  const today = getLocalToday();
  const localToday = parseLocalDate(today);
  const thirtyDaysAgo = toLocalIsoDay(
    new Date(localToday.getTime() - 30 * 24 * 60 * 60 * 1000)
  );

  const [startDate, setStartDate] = useState(thirtyDaysAgo);
  const [endDate, setEndDate] = useState(today);
  // What the finished export did, shown on the button for two seconds.
  const [exported, setExported] = useState('');
  const [problem, setProblem] = useState('');
  const [calendarOpen, setCalendarOpen] = useState<'start' | 'end' | null>(null);

  const toExport = useMemo(
    () => transactionsToExport(transactions, startDate, endDate),
    [transactions, startDate, endDate],
  );
  const filteredCount = toExport.length;

  const showOutcome = (message: string) => {
    setProblem('');
    setExported(message);
    setTimeout(() => setExported(''), 2000);
  };

  const handleExport = async () => {
    if (toExport.length === 0) return;
    const csvContent = transactionsToCsv(toExport, budgets);

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const fileName = `covault-transactions-${startDate}-to-${endDate}.csv`;

    // On native platforms, save the CSV directly to the Documents folder so
    // the user can find it in their device's file manager without going
    // through the share sheet.  Falls back to the cache + share approach
    // if the direct write fails (e.g. on devices where Documents is
    // unavailable).
    if (Capacitor.isNativePlatform()) {
      try {
        await Filesystem.writeFile({
          path: fileName,
          data: csvContent,
          directory: Directory.Documents,
          encoding: Encoding.UTF8,
        });
        showOutcome('Saved to Documents');
      } catch (docErr) {
        // Directory.Documents may not be available on all devices – fall
        // back to writing to Cache and opening the system share sheet.
        log.warn('[ExportCSV] Documents write failed, falling back to share:', docErr);
        try {
          await Filesystem.writeFile({
            path: fileName,
            data: csvContent,
            directory: Directory.Cache,
            encoding: Encoding.UTF8,
          });

          const uriResult = await Filesystem.getUri({
            path: fileName,
            directory: Directory.Cache,
          });

          await Share.share({
            title: 'Covault Transactions',
            files: [uriResult.uri],
            dialogTitle: 'Save or share CSV',
          });
          showOutcome('Shared');
        } catch (shareErr) {
          log.warn('[ExportCSV] Share fallback failed:', shareErr);
          // Closing the share sheet is a choice, not a failure.
          if (!/cancel/i.test(String((shareErr as Error)?.message ?? shareErr))) {
            setProblem('The file wasn’t saved. Try exporting again.');
          }
        }
      }
      return;
    }

    // Fallback: standard blob download for desktop/web browsers
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', fileName);
    link.style.visibility = 'hidden';
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    showOutcome('Downloaded');
  };

  return (
    <SettingsCard id="settings-export-container">
      <SectionHeader title="Export Transactions" subtitle="Download a CSV report for a date range." className="mb-4" />

      <div className="flex gap-3 mb-4">
        <div className="flex-1">
          <label htmlFor="export-start-date" className="text-[10px] font-semibold text-slate-400 dark:text-slate-500 tracking-wide block mb-1">
            From
          </label>
          <button
            id="export-start-date"
            type="button"
            onClick={() => setCalendarOpen('start')}
            className="w-full px-3 py-2.5 text-xs text-left bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-700 dark:text-slate-200 active:scale-[0.98] transition-all"
          >
            {new Date(startDate + 'T00:00:00').toLocaleDateString()}
          </button>
        </div>
        <div className="flex-1">
          <label htmlFor="export-end-date" className="text-[10px] font-semibold text-slate-400 dark:text-slate-500 tracking-wide block mb-1">
            To
          </label>
          <button
            id="export-end-date"
            type="button"
            onClick={() => setCalendarOpen('end')}
            className="w-full px-3 py-2.5 text-xs text-left bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-700 dark:text-slate-200 active:scale-[0.98] transition-all"
          >
            {new Date(endDate + 'T00:00:00').toLocaleDateString()}
          </button>
        </div>
      </div>

      {calendarOpen === 'start' && (
        <CalendarPicker
          value={startDate}
          onChange={(date) => setStartDate(date)}
          onClose={() => setCalendarOpen(null)}
        />
      )}
      {calendarOpen === 'end' && (
        <CalendarPicker
          value={endDate}
          onChange={(date) => setEndDate(date)}
          onClose={() => setCalendarOpen(null)}
        />
      )}

      <button
        onClick={handleExport}
        disabled={filteredCount === 0}
        className={`w-full flex items-center justify-center gap-2 py-3.5 rounded-2xl text-xs font-semibold tracking-wide transition-all duration-200 active:scale-[0.97] ${
          exported
            ? 'bg-emerald-500 text-white'
            : filteredCount === 0
              ? 'bg-slate-200 dark:bg-slate-700 text-slate-400 dark:text-slate-500 cursor-not-allowed'
              : 'bg-emerald-50 dark:bg-emerald-900/20 border-2 border-emerald-500/30 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-100 dark:hover:bg-emerald-900/30'
        }`}
      >
        {exported && (
          <svg
            className="w-4 h-4"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M20 6L9 17l-5-5" />
          </svg>
        )}
        {exported || (filteredCount === 0
          ? 'No Transactions'
          : `Export ${filteredCount} Transaction${filteredCount !== 1 ? 's' : ''}`)}
      </button>

      {problem && (
        <p role="alert" className="mt-3 text-[11px] font-medium text-rose-500 dark:text-rose-400">
          {problem}
        </p>
      )}
    </SettingsCard>
  );
};

export default ExportTransactionsSection;
