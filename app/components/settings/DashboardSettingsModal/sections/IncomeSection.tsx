// app/components/settings/DashboardSettingsModal/sections/IncomeSection.tsx
import React, { useState, useEffect, useRef } from 'react';
import type { DashboardUser } from '../DashboardSettingsModal';
import SettingsCard from '../../../common/SettingsCard';
import SectionHeader from '../../../common/SectionHeader';
import { parseManualAmount } from '../../../../lib/money/manualAmount';

/**
 * Zero is refused along with anything unreadable. The dashboard treats an
 * income of 0 as "not set yet" and measures against a $5,000 placeholder, so
 * saving 0 used to show a balance built on money nobody entered.
 */
export const INCOME_INPUT_ERROR = 'Enter an income greater than zero, with up to two decimal places.';

interface IncomeSectionProps {
  isSharedAccount: boolean;
  user: DashboardUser | null | undefined;
  onUpdateUserIncome: (income: number) => void;
}

const IncomeSection: React.FC<IncomeSectionProps> = ({
  isSharedAccount,
  user,
  onUpdateUserIncome,
}) => {
  // Local input state so the field behaves normally
  const [inputValue, setInputValue] = useState('');
  // Track if user is currently editing to prevent unwanted resets
  const isEditingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  // Sync UI when user is loaded or updated (but not while actively editing)
  useEffect(() => {
    if (user?.monthlyIncome !== undefined && user?.monthlyIncome !== null && !isEditingRef.current) {
      setInputValue(user.monthlyIncome.toString());
    }
  }, [user?.monthlyIncome]);

  const handleFocus = () => {
    isEditingRef.current = true;
  };

  const handleChange = (val: string) => {
    setError(null);
    setInputValue(val);
  };

  const handleBlur = () => {
    isEditingRef.current = false;
    
    // Empty field: restore previous saved value instead of saving 0
    if (inputValue.trim() === '') {
      const currentIncome = user?.monthlyIncome ?? 0;
      setInputValue(currentIncome.toString());
      return;
    } else {
      // The whole value must be an amount, read the same way manual entry
      // reads one — never a numeric prefix, never an exponent like 1e9.
      const income = parseManualAmount(inputValue.trim());
      if (income !== null) {
        setError(null);
        onUpdateUserIncome(income);
      } else {
        // Put the saved value back, and say why.
        const currentIncome = user?.monthlyIncome ?? 0;
        setInputValue(currentIncome.toString());
        setError(INCOME_INPUT_ERROR);
      }
    }
  };

  return (
    <SettingsCard id="settings-income-container">
      <SectionHeader
        title={isSharedAccount ? 'My Monthly Income' : 'Monthly Income'}
        subtitle={isSharedAccount
          ? "Your income contribution. Your partner's income will be added automatically."
          : 'This defines your total cash flow for the month.'}
        className="mb-4"
      />

      {/* Input */}
      <div className="flex items-center space-x-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl px-4 py-3">
        <span className="text-slate-400 font-black">$</span>
        <input
          type="number"
          inputMode="decimal"
          value={inputValue}
          onFocus={handleFocus}
          onChange={(e) => handleChange(e.target.value)}
          onBlur={handleBlur}
          className="bg-transparent w-full outline-none font-black text-slate-600 dark:text-slate-100"
          placeholder="0"
          aria-label={isSharedAccount ? 'My monthly income' : 'Monthly income'}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'settings-income-error' : undefined}
        />
      </div>
      {error && (
        <p
          id="settings-income-error"
          role="alert"
          className="mt-3 text-[11px] font-medium text-rose-500 dark:text-rose-400"
        >
          {error}
        </p>
      )}
    </SettingsCard>
  );
};

export default IncomeSection;
