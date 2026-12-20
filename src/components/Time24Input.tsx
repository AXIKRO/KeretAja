import React, { useEffect, useState } from 'react';

export interface Time24InputProps {
  id: string;
  testId?: string;
  value: string;
  onChange: (value: string) => void;
  ariaLabel?: string;
  required?: boolean;
  compact?: boolean;
}

function normalizeHHMM(raw: string, fallback: string): string {
  const digits = raw.replace(/\D/g, '');
  let hh = '';
  let mm = '';
  if (raw.includes(':')) {
    const [hPart = '', mPart = ''] = raw.split(':');
    hh = hPart.replace(/\D/g, '').slice(0, 2);
    mm = mPart.replace(/\D/g, '').slice(0, 2);
  } else if (digits.length >= 3) {
    hh = digits.slice(0, digits.length - 2).slice(0, 2);
    mm = digits.slice(-2);
  } else {
    return fallback;
  }

  const hNum = Number(hh);
  const mNum = Number(mm);
  if (!Number.isFinite(hNum) || !Number.isFinite(mNum)) return fallback;
  if (hNum < 0 || hNum > 23 || mNum < 0 || mNum > 59) return fallback;
  return `${String(hNum).padStart(2, '0')}:${String(mNum).padStart(2, '0')}`;
}

export const Time24Input: React.FC<Time24InputProps> = ({
  id,
  testId,
  value,
  onChange,
  ariaLabel = 'Waktu 24 jam WIB',
  required = false,
  compact = false,
}) => {
  const [draft, setDraft] = useState<string>(value);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    let next = e.target.value.replace(/[^\d:]/g, '').slice(0, 5);
    // Auto-insert colon when typing 3 or 4 plain digits
    if (!next.includes(':') && next.length === 4) {
      next = `${next.slice(0, 2)}:${next.slice(2, 4)}`;
    }
    setDraft(next);
    if (/^([01]\d|2[0-3]):[0-5]\d$/.test(next)) {
      onChange(next);
    }
  };

  const handleBlur = () => {
    const normalized = normalizeHHMM(draft, value);
    setDraft(normalized);
    if (normalized !== value) {
      onChange(normalized);
    }
  };

  return (
    <div
      className="time24-wrap"
      style={compact ? { paddingRight: 8 } : undefined}
    >
      <input
        id={id}
        data-testid={testId || id}
        type="text"
        inputMode="numeric"
        maxLength={5}
        pattern="^([01]\d|2[0-3]):[0-5]\d$"
        placeholder="10:00"
        aria-label={ariaLabel}
        required={required}
        className="time24-input tabular-nums"
        style={compact ? { width: 62, padding: '6px 4px 6px 8px', fontSize: 13.5 } : undefined}
        value={draft}
        onChange={handleChange}
        onBlur={handleBlur}
      />
      <span className="time24-unit">WIB</span>
    </div>
  );
};
