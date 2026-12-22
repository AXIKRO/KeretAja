import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  CheckCircle2,
  Clock,
  MapPin,
  MessageSquarePlus,
  Route,
  SlidersHorizontal,
  ThumbsUp,
  Trash2,
} from 'lucide-react';
import type {
  AccessMode,
  CommunityReport,
  LocationInputValue,
  RailLine,
  ReportCategory,
  RoutineTrip,
  SavedPlace,
  Station,
  UserPreferences,
  VoteType,
} from '@shared/types';
import { fetchReports, postReport, postReportVote } from '../lib/api';
import {
  addSavedPlace,
  deleteRoutineTrip,
  deleteSavedPlace,
  getClientId,
  savePreferences,
} from '../lib/storage';
import { underWhiteText } from '../lib/color';
import { useAnnounce } from '../lib/interaction';

export interface InfoProfileTabProps {
  stations: Station[];
  lines: RailLine[];
  savedPlaces: SavedPlace[];
  routineTrips: RoutineTrip[];
  preferences: UserPreferences;
  onPlacesChanged: () => void;
  onRoutinesChanged: () => void;
  onPrefsChanged: () => void;
  onLoadRoutine: (trip: RoutineTrip) => void;
  onOpenPinPickerForPlace: () => void;
  pickedPlaceLocation: LocationInputValue | null;
  onConsumePickedPlace: () => void;
}

const REPORT_CATEGORIES: { value: ReportCategory; label: string }[] = [
  { value: 'DELAY', label: 'Kereta Terlambat / Tertahan Sinyal' },
  { value: 'DISRUPTION', label: 'Gangguan Lintas' },
  { value: 'TAPIN_QUEUE', label: 'Antrean Tap-In Panjang' },
  { value: 'CROWDING', label: 'Kepadatan Tinggi' },
];

const PLACE_PRESETS = ['Rumah', 'Kantor', 'Kampus', 'Stasiun Favorit'];

function getCategoryLabel(category: ReportCategory): string {
  return (
    REPORT_CATEGORIES.find((c) => c.value === category)?.label || category
  );
}

function getRemainingMinutes(report: CommunityReport): number {
  if (typeof report.remainingMinutes === 'number') {
    return Math.max(0, report.remainingMinutes);
  }
  const exp = new Date(report.expiresAt).getTime();
  if (!Number.isFinite(exp)) return 0;
  return Math.max(0, Math.ceil((exp - Date.now()) / 60000));
}

function getAccessModeLabel(mode: AccessMode): string {
  if (mode === 'walk') return 'Jalan Kaki';
  if (mode === 'car') return 'Mobil';
  return 'Motor/Ojol';
}

export const InfoProfileTab: React.FC<InfoProfileTabProps> = ({
  stations,
  lines,
  savedPlaces,
  routineTrips,
  preferences,
  onPlacesChanged,
  onRoutinesChanged,
  onPrefsChanged,
  onLoadRoutine,
  onOpenPinPickerForPlace,
  pickedPlaceLocation,
  onConsumePickedPlace,
}) => {
  // Reports state
  const [lineFilter, setLineFilter] = useState<string>('ALL');
  const [reports, setReports] = useState<CommunityReport[]>([]);
  const [loadingReports, setLoadingReports] = useState<boolean>(true);
  const [reportsError, setReportsError] = useState<string | null>(null);
  useAnnounce(reportsError);
  const [voteFeedback, setVoteFeedback] = useState<string | null>(null);
  useAnnounce(voteFeedback);
  const [votingId, setVotingId] = useState<string | null>(null);

  // Report creation form state
  const [showReportForm, setShowReportForm] = useState<boolean>(false);
  const [reportAuthor, setReportAuthor] = useState<string>(
    preferences.displayAuthor || 'Komuter'
  );
  const [reportLineId, setReportLineId] = useState<string>(
    lines[0]?.id || 'BOGOR'
  );
  const [reportStationId, setReportStationId] = useState<string>(
    stations[0]?.id || 'MRI'
  );
  const [reportCategory, setReportCategory] = useState<ReportCategory>('DELAY');
  const [reportDelayMin, setReportDelayMin] = useState<number>(10);
  const [reportNote, setReportNote] = useState<string>('');
  const [submittingReport, setSubmittingReport] = useState<boolean>(false);
  const [submitReportError, setSubmitReportError] = useState<string | null>(null);
  useAnnounce(submitReportError);
  const [submitReportSuccess, setSubmitReportSuccess] = useState<string | null>(null);
  useAnnounce(submitReportSuccess);

  // Saved Place form state
  const [placeLabel, setPlaceLabel] = useState<string>('Rumah');
  const [placeStationId, setPlaceStationId] = useState<string>('');
  const [pickedCoords, setPickedCoords] = useState<LocationInputValue | null>(null);
  const [placeError, setPlaceError] = useState<string | null>(null);
  useAnnounce(placeError);

  // Preferences draft state
  const [prefState, setPrefState] = useState<UserPreferences>(preferences);
  const [prefSavedNotice, setPrefSavedNotice] = useState<boolean>(false);

  useEffect(() => {
    setPrefState(preferences);
    setReportAuthor(preferences.displayAuthor || 'Komuter');
  }, [preferences]);

  useEffect(() => {
    if (lines.length > 0 && !lines.some((l) => l.id === reportLineId)) {
      setReportLineId(lines[0].id);
    }
  }, [lines, reportLineId]);

  const stationsForSelectedLine = useMemo(() => {
    const filtered = stations.filter((s) => s.lines.includes(reportLineId));
    return filtered.length > 0 ? filtered : stations;
  }, [stations, reportLineId]);

  useEffect(() => {
    if (
      stationsForSelectedLine.length > 0 &&
      !stationsForSelectedLine.some((s) => s.id === reportStationId)
    ) {
      setReportStationId(stationsForSelectedLine[0].id);
    }
  }, [stationsForSelectedLine, reportStationId]);

  useEffect(() => {
    if (!pickedPlaceLocation) return;
    setPickedCoords(pickedPlaceLocation);
    setPlaceStationId('');
    setPlaceError(null);
    onConsumePickedPlace();
  }, [pickedPlaceLocation, onConsumePickedPlace]);

  const loadReports = useCallback(async () => {
    setLoadingReports(true);
    setReportsError(null);
    try {
      const res = await fetchReports(
        lineFilter === 'ALL' ? undefined : { lineId: lineFilter }
      );
      setReports(Array.isArray(res.reports) ? res.reports : []);
    } catch (err: unknown) {
      setReportsError(
        err instanceof Error ? err.message : 'Gagal memuat laporan komunitas.'
      );
    } finally {
      setLoadingReports(false);
    }
  }, [lineFilter]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitReportError(null);
    setSubmitReportSuccess(null);
    setSubmittingReport(true);

    try {
      const cleanAuthor = reportAuthor.trim() || 'Komuter';
      if (cleanAuthor !== preferences.displayAuthor) {
        savePreferences({ ...prefState, displayAuthor: cleanAuthor });
        onPrefsChanged();
      }

      await postReport({
        clientId: getClientId(),
        displayAuthor: cleanAuthor,
        lineId: reportLineId,
        stationId: reportStationId,
        category: reportCategory,
        estimatedDelayMin: Math.max(0, Math.min(180, Number(reportDelayMin) || 0)),
        note: reportNote.trim(),
      });

      setReportNote('');
      setShowReportForm(false);
      setSubmitReportSuccess('Laporan berhasil dikirim ke komunitas.');
      await loadReports();
    } catch (err: unknown) {
      setSubmitReportError(
        err instanceof Error
          ? err.message
          : 'Gagal mengirim laporan. Silakan coba lagi.'
      );
    } finally {
      setSubmittingReport(false);
    }
  };

  const handleVote = async (reportId: string, voteType: VoteType) => {
    setVoteFeedback(null);
    setVotingId(reportId);
    try {
      const res = await postReportVote(reportId, {
        clientId: getClientId(),
        voteType,
      });
      setReports((prev) =>
        prev
          .map((item) => (item.id === reportId ? res.report : item))
          .filter((item) => item.status === 'ACTIVE')
      );
      setVoteFeedback(
        voteType === 'CONFIRM'
          ? 'Terima kasih! Konfirmasi Anda memperpanjang masa aktif laporan.'
          : 'Suara kondisi normal tercatat.'
      );
    } catch (err: unknown) {
      setVoteFeedback(
        err instanceof Error
          ? err.message
          : 'Gagal memberikan suara pada laporan ini.'
      );
    } finally {
      setVotingId(null);
    }
  };

  const handleSavePlace = (e: React.FormEvent) => {
    e.preventDefault();
    setPlaceError(null);
    const label = placeLabel.trim();
    if (!label) {
      setPlaceError('Nama label tempat wajib diisi (misal: Rumah atau Kantor).');
      return;
    }

    if (pickedCoords) {
      addSavedPlace({
        label,
        address: pickedCoords.label,
        lat: pickedCoords.lat,
        lng: pickedCoords.lng,
      });
      setPickedCoords(null);
      onPlacesChanged();
      return;
    }

    const st = stations.find((s) => s.id === placeStationId);
    if (!st) {
      setPlaceError('Pilih stasiun atau pilih titik di peta terlebih dahulu.');
      return;
    }

    addSavedPlace({
      label,
      address: `Area Stasiun ${st.name} (${st.city})`,
      lat: st.lat,
      lng: st.lng,
      preferredStationId: st.id,
    });
    setPlaceStationId('');
    onPlacesChanged();
  };

  const handlePrefUpdate = (patch: Partial<UserPreferences>) => {
    const next = savePreferences({ ...prefState, ...patch });
    setPrefState(next);
    onPrefsChanged();
    setPrefSavedNotice(true);
    window.setTimeout(() => setPrefSavedNotice(false), 1800);
  };

  return (
    <div className="view-container" data-testid="info-profile-tab">
      <header className="view-header">
        <h1 className="view-title">Info &amp; Profil</h1>
        <p className="view-subtitle">
          Laporan kondisi lintas dari sesama penumpang, tempat favorit, rute rutin, dan
          preferensi perjalanan Anda.
        </p>
      </header>

      <div className="profile-stack profile-columns">
        {/* SECTION 1: Laporan komunitas */}
        <section className="card card-padded" aria-labelledby="sec-community-reports">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
              marginBottom: 12,
            }}
          >
            <div>
              <h2
                id="sec-community-reports"
                style={{ fontSize: 17, fontWeight: 800, letterSpacing: '-0.02em' }}
              >
                Laporan komunitas
              </h2>
              <p style={{ fontSize: 12.5, color: 'var(--ink-secondary)', marginTop: 2 }}>
                Laporan terverifikasi otomatis menyesuaikan estimasi jadwal lintas.
              </p>
            </div>
            <button
              type="button"
              id="btn-toggle-report-form"
              data-testid="toggle-report-form-btn"
              className={`btn btn-sm ${showReportForm ? 'btn-secondary' : 'btn-primary'}`}
              onClick={() => {
                setShowReportForm((v) => !v);
                setSubmitReportError(null);
                setSubmitReportSuccess(null);
              }}
            >
              <MessageSquarePlus size={15} aria-hidden="true" />
              <span>{showReportForm ? 'Tutup Form' : 'Lapor Kondisi'}</span>
            </button>
          </div>

          {/* Line filter chips */}
          <div className="chip-row" style={{ marginBottom: 12 }}>
            <button
              type="button"
              id="report-filter-ALL"
              data-testid="report-filter-ALL"
              className={`chip ${lineFilter === 'ALL' ? 'active' : ''}`}
              onClick={() => setLineFilter('ALL')}
            >
              Semua Lintas
            </button>
            {lines.map((line) => {
              const active = lineFilter === line.id;
              return (
                <button
                  key={line.id}
                  type="button"
                  id={`report-filter-${line.id}`}
                  data-testid={`report-filter-${line.id}`}
                  className={`chip ${active ? 'active' : ''}`}
                  style={
                    active
                      ? { backgroundColor: underWhiteText(line.colorHex), borderColor: underWhiteText(line.colorHex) }
                      : undefined
                  }
                  onClick={() => setLineFilter(line.id)}
                >
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: '9999px',
                      backgroundColor: active ? '#ffffff' : line.colorHex,
                    }}
                    aria-hidden="true"
                  />
                  <span>{line.shortName}</span>
                </button>
              );
            })}
          </div>

          {submitReportSuccess && (
            <div
              className="warning-banner"
              style={{
                background: 'var(--accent-ok-bg)',
                borderColor: 'var(--accent-ok-border)',
                color: 'hsl(149, 68%, 22%)',
                marginBottom: 12,
              }}
            >
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>{submitReportSuccess}</span>
            </div>
          )}

          {submitReportError && (
            <div
              className="warning-banner delay"
              style={{ marginBottom: 12 }}
              data-testid="report-submit-error"
            >
              <AlertTriangle size={16} aria-hidden="true" />
              <span>{submitReportError}</span>
            </div>
          )}

          {/* Inline Report Form */}
          {showReportForm && (
            <form
              onSubmit={handleSubmitReport}
              data-testid="report-form"
              style={{
                padding: 14,
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-subtle)',
                border: '1px solid var(--border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                marginBottom: 14,
              }}
            >
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                  gap: 10,
                }}
              >
                <label className="input-group">
                  <span className="input-label">Nama Panggilan (opsional)</span>
                  <input
                    id="report-author-input"
                    data-testid="report-author-input"
                    type="text"
                    maxLength={40}
                    className="input-field"
                    placeholder="Komuter"
                    value={reportAuthor}
                    onChange={(e) => setReportAuthor(e.target.value)}
                  />
                </label>

                <label className="input-group">
                  <span className="input-label">Lintas</span>
                  <select
                    id="report-line-select"
                    data-testid="report-line-select"
                    className="select-field"
                    value={reportLineId}
                    onChange={(e) => setReportLineId(e.target.value)}
                  >
                    {lines.map((line) => (
                      <option key={line.id} value={line.id}>
                        {line.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="input-group">
                  <span className="input-label">Stasiun</span>
                  <select
                    id="report-station-select"
                    data-testid="report-station-select"
                    className="select-field"
                    value={reportStationId}
                    onChange={(e) => setReportStationId(e.target.value)}
                  >
                    {stationsForSelectedLine.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.name} ({st.id})
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                  gap: 10,
                }}
              >
                <label className="input-group">
                  <span className="input-label">Kategori Kondisi</span>
                  <select
                    id="report-category-select"
                    data-testid="report-category-select"
                    className="select-field"
                    value={reportCategory}
                    onChange={(e) =>
                      setReportCategory(e.target.value as ReportCategory)
                    }
                  >
                    {REPORT_CATEGORIES.map((cat) => (
                      <option key={cat.value} value={cat.value}>
                        {cat.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="input-group">
                  <span className="input-label">Estimasi Delay (menit, 0–180)</span>
                  <input
                    id="report-delay-input"
                    data-testid="report-delay-input"
                    type="number"
                    min={0}
                    max={180}
                    className="input-field tabular-nums"
                    value={reportDelayMin}
                    onChange={(e) =>
                      setReportDelayMin(
                        Math.max(0, Math.min(180, Number(e.target.value) || 0))
                      )
                    }
                  />
                </label>
              </div>

              <label className="input-group">
                <span className="input-label">Catatan Singkat</span>
                <textarea
                  id="report-note-input"
                  data-testid="report-note-input"
                  className="textarea-field"
                  maxLength={240}
                  placeholder="Misal: Tertahan sinyal masuk Manggarai ±10 menit"
                  value={reportNote}
                  onChange={(e) => setReportNote(e.target.value)}
                />
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button
                  type="button"
                  id="btn-cancel-report"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setShowReportForm(false)}
                >
                  Batal
                </button>
                <button
                  type="submit"
                  id="btn-submit-report"
                  data-testid="submit-report-btn"
                  className="btn btn-primary btn-sm"
                  disabled={submittingReport}
                >
                  {submittingReport ? 'Mengirim...' : 'Kirim Laporan'}
                </button>
              </div>
            </form>
          )}

          {voteFeedback && (
            <div
              className="warning-banner"
              style={{ marginBottom: 12 }}
              data-testid="report-vote-feedback"
            >
              <span>{voteFeedback}</span>
            </div>
          )}

          {loadingReports ? (
            <div
              className="empty-state"
              role="status"
              style={{ flexDirection: 'row', justifyContent: 'center' }}
            >
              <span className="spinner" aria-hidden="true" />
              <span>Memuat laporan komunitas...</span>
            </div>
          ) : reportsError ? (
            <div className="warning-banner delay">
              {reportsError}
            </div>
          ) : reports.length === 0 ? (
            <div className="empty-state" data-testid="reports-empty-state">
              <CheckCircle2 size={22} aria-hidden="true" />
              <p style={{ fontSize: 13.5, fontWeight: 600 }}>
                Belum ada laporan gangguan aktif untuk filter ini.
              </p>
              <p style={{ fontSize: 12.5 }}>
                Perjalanan lintas terpantau lancar sesuai jadwal.
              </p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {reports.map((report) => {
                const ttl = getRemainingMinutes(report);
                return (
                  <article
                    key={report.id}
                    className="report-card"
                    data-testid={`report-card-${report.id}`}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div className="chip-row">
                        <span
                          className="line-pill"
                          style={{
                            backgroundColor: underWhiteText(report.colorHex || 'var(--accent-dark)'),
                          }}
                        >
                          {report.lineName || report.lineId}
                        </span>
                        <span className="badge badge-neutral">
                          Stasiun {report.stationName || report.stationId}
                        </span>
                      </div>
                      <span
                        className={`badge ${
                          report.verified ? 'badge-safe' : 'badge-warn'
                        }`}
                      >
                        {report.verified ? 'Terverifikasi' : 'Belum Terverifikasi'}
                      </span>
                    </div>

                    <div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        <strong style={{ fontSize: 14, fontWeight: 700 }}>
                          {getCategoryLabel(report.category)}
                        </strong>
                        {report.estimatedDelayMin > 0 && (
                          <span className="badge badge-danger tabular-nums">
                            +{report.estimatedDelayMin} mnt
                          </span>
                        )}
                      </div>
                      {report.note && (
                        <p
                          style={{
                            marginTop: 4,
                            fontSize: 13.5,
                            color: 'var(--ink-primary)',
                            lineHeight: 1.45,
                          }}
                        >
                          {report.note}
                        </p>
                      )}
                      <p
                        className="tabular-nums"
                        style={{
                          marginTop: 4,
                          fontSize: 12,
                          color: 'var(--ink-secondary)',
                        }}
                      >
                        Oleh {report.displayAuthor} · Kedaluwarsa dlm {ttl} mnt
                      </p>
                    </div>

                    <div className="report-actions">
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          id={`btn-vote-confirm-${report.id}`}
                          data-testid={`vote-confirm-${report.id}`}
                          className="btn btn-secondary btn-sm tabular-nums"
                          disabled={votingId === report.id}
                          onClick={() => handleVote(report.id, 'CONFIRM')}
                        >
                          <ThumbsUp size={13} aria-hidden="true" />
                          <span>Masih Terjadi ({report.confirmCount})</span>
                        </button>
                        <button
                          type="button"
                          id={`btn-vote-resolved-${report.id}`}
                          data-testid={`vote-resolved-${report.id}`}
                          className="btn btn-ghost btn-sm tabular-nums"
                          disabled={votingId === report.id}
                          onClick={() => handleVote(report.id, 'RESOLVED')}
                        >
                          <CheckCircle2 size={13} aria-hidden="true" />
                          <span>Sudah Normal ({report.resolvedCount})</span>
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <div className="profile-stack profile-secondary">
        {/* SECTION 2: Tempat Favorit */}
        <section className="card card-padded profile-section" aria-labelledby="sec-saved-places">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Bookmark size={17} aria-hidden="true" />
            <h2
              id="sec-saved-places"
              style={{ fontSize: 17, fontWeight: 800, letterSpacing: '-0.02em' }}
            >
              Tempat Favorit
            </h2>
          </div>

          {savedPlaces.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
              Belum ada tempat favorit tersimpan. Tambahkan Rumah, Kantor, atau titik
              sering dikunjungi agar lebih cepat saat merencanakan rute.
            </p>
          ) : (
            <ul style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {savedPlaces.map((place) => (
                <li
                  key={place.id}
                  className="saved-item"
                  data-testid={`saved-place-${place.id}`}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 700 }}>{place.label}</div>
                    <div
                      style={{
                        fontSize: 12.5,
                        color: 'var(--ink-secondary)',
                        marginTop: 2,
                      }}
                    >
                      {place.address}
                    </div>
                  </div>
                  <button
                    type="button"
                    id={`btn-delete-place-${place.id}`}
                    data-testid={`delete-place-${place.id}`}
                    className="btn btn-ghost btn-icon"
                    aria-label={`Hapus tempat ${place.label}`}
                    onClick={() => {
                      deleteSavedPlace(place.id);
                      onPlacesChanged();
                    }}
                  >
                    <Trash2 size={16} />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <form
            onSubmit={handleSavePlace}
            style={{
              padding: 12,
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg-subtle)',
              border: '1px solid var(--border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div className="chip-row">
              {PLACE_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={`chip ${placeLabel === preset ? 'active' : ''}`}
                  onClick={() => setPlaceLabel(preset)}
                >
                  {preset}
                </button>
              ))}
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: 10,
              }}
            >
              <label className="input-group">
                <span className="input-label">Label Tempat</span>
                <input
                  id="saved-place-label"
                  data-testid="saved-place-label-input"
                  type="text"
                  className="input-field"
                  placeholder="Contoh: Rumah / Kantor"
                  value={placeLabel}
                  onChange={(e) => setPlaceLabel(e.target.value)}
                />
              </label>

              <label className="input-group">
                <span className="input-label">Pilih Stasiun Terdekat</span>
                <select
                  id="saved-place-station"
                  data-testid="saved-place-station-select"
                  className="select-field"
                  value={placeStationId}
                  onChange={(e) => {
                    setPlaceStationId(e.target.value);
                    setPickedCoords(null);
                    setPlaceError(null);
                  }}
                >
                  <option value="">-- Pilih Stasiun --</option>
                  {stations.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name} ({st.city})
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <button
                type="button"
                id="btn-place-pick-map"
                data-testid="place-pick-map-btn"
                className="btn btn-secondary btn-sm"
                onClick={onOpenPinPickerForPlace}
              >
                <MapPin size={14} aria-hidden="true" />
                <span>
                  {pickedCoords ? `Pin: ${pickedCoords.label}` : 'Pilih di Peta'}
                </span>
              </button>

              <button
                type="submit"
                id="btn-save-place"
                data-testid="save-place-btn"
                className="btn btn-primary btn-sm"
              >
                Simpan Tempat
              </button>
            </div>

            {placeError && (
              <p style={{ fontSize: 12.5, color: 'var(--accent-danger)' }}>
                {placeError}
              </p>
            )}
          </form>
        </section>

        {/* SECTION 3: Rute Rutin Tersimpan */}
        <section className="card card-padded profile-section" aria-labelledby="sec-routine-trips">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Route size={17} aria-hidden="true" />
            <h2
              id="sec-routine-trips"
              style={{ fontSize: 17, fontWeight: 800, letterSpacing: '-0.02em' }}
            >
              Rute Rutin Tersimpan
            </h2>
          </div>

          {routineTrips.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
              Belum ada rute rutin tersimpan. Setelah merencanakan perjalanan di tab
              Rencanakan, tekan &ldquo;Simpan sebagai Rutin&rdquo; untuk akses cepat.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {routineTrips.map((trip) => (
                <article
                  key={trip.id}
                  className="saved-item"
                  style={{ flexWrap: 'wrap' }}
                  data-testid={`routine-card-${trip.id}`}
                >
                  <div style={{ minWidth: 0, flex: '1 1 220px' }}>
                    <div style={{ fontSize: 14, fontWeight: 700 }}>{trip.name}</div>
                    <div
                      style={{
                        fontSize: 12.5,
                        color: 'var(--ink-secondary)',
                        marginTop: 2,
                      }}
                    >
                      {trip.originLabel} → {trip.destLabel}
                    </div>
                    <div className="chip-row" style={{ marginTop: 6 }}>
                      <span className="badge badge-neutral tabular-nums">
                        <Clock size={11} aria-hidden="true" />
                        <span>Tiba {trip.targetArrivalTime} WIB</span>
                      </span>
                      <span className="badge badge-safe">{trip.safetyMode}</span>
                      <span className="badge badge-neutral">
                        {getAccessModeLabel(trip.accessMode)}
                      </span>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      id={`btn-load-routine-${trip.id}`}
                      data-testid={`load-routine-${trip.id}`}
                      className="btn btn-primary btn-sm"
                      onClick={() => onLoadRoutine(trip)}
                    >
                      Muat ke Perencana
                    </button>
                    <button
                      type="button"
                      id={`btn-delete-routine-${trip.id}`}
                      data-testid={`delete-routine-${trip.id}`}
                      className="btn btn-ghost btn-icon"
                      aria-label={`Hapus rute ${trip.name}`}
                      onClick={() => {
                        deleteRoutineTrip(trip.id);
                        onRoutinesChanged();
                      }}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        {/* SECTION 4: Preferensi Default */}
        <section className="card card-padded profile-section" aria-labelledby="sec-preferences">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <SlidersHorizontal size={17} aria-hidden="true" />
              <h2
                id="sec-preferences"
                style={{ fontSize: 17, fontWeight: 800, letterSpacing: '-0.02em' }}
              >
                Preferensi Default
              </h2>
            </div>
            {prefSavedNotice && (
              <span className="badge badge-safe" role="status">
                Tersimpan
              </span>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <label className="input-group">
              <span className="input-label">Nama Panggilan Komunitas</span>
              <input
                id="pref-display-author"
                data-testid="pref-display-author"
                type="text"
                maxLength={40}
                className="input-field"
                value={prefState.displayAuthor}
                onChange={(e) =>
                  handlePrefUpdate({ displayAuthor: e.target.value })
                }
              />
            </label>

            <div className="input-group">
              <div className="input-label">
                <span>Buffer Tiba Sebelum Target</span>
                <span className="tabular-nums">{prefState.arrivalBufferMin} mnt</span>
              </div>
              <input
                id="pref-arrival-buffer"
                aria-label="Buffer Tiba Sebelum Target"
                data-testid="pref-arrival-buffer"
                type="range"
                min={0}
                max={30}
                step={1}
                className="slider-field"
                value={prefState.arrivalBufferMin}
                onChange={(e) =>
                  handlePrefUpdate({ arrivalBufferMin: Number(e.target.value) })
                }
              />
            </div>

            <div className="input-group">
              <div className="input-label">
                <span>Buffer Masuk Stasiun (Parkir &amp; Tap-In)</span>
                <span className="tabular-nums">{prefState.entryBufferMin} mnt</span>
              </div>
              <input
                id="pref-entry-buffer"
                aria-label="Buffer Masuk Stasiun (Parkir & Tap-In)"
                data-testid="pref-entry-buffer"
                type="range"
                min={5}
                max={25}
                step={1}
                className="slider-field"
                value={prefState.entryBufferMin}
                onChange={(e) =>
                  handlePrefUpdate({ entryBufferMin: Number(e.target.value) })
                }
              />
            </div>

            <div className="input-group">
              <span className="input-label">Moda Akses Stasiun Asal Default</span>
              <div className="segmented" role="group" aria-label="Moda akses default">
                {(
                  [
                    { value: 'motorcycle', label: 'Motor/Ojol' },
                    { value: 'walk', label: 'Jalan Kaki' },
                    { value: 'car', label: 'Mobil' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    id={`pref-access-${opt.value}`}
                    data-testid={`pref-access-${opt.value}`}
                    className={`segmented-btn ${
                      prefState.accessMode === opt.value ? 'active' : ''
                    }`}
                    onClick={() => handlePrefUpdate({ accessMode: opt.value })}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>
        </div>
      </div>
    </div>
  );
};

export default InfoProfileTab;
