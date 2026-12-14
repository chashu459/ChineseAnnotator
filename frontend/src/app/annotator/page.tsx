"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  FiBook,
  FiBookOpen,
  FiBookmark,
  FiMinus,
  FiMenu,
  FiPlus,
  FiRotateCcw,
  FiRotateCw,
  FiSave,
  FiSearch,
} from "react-icons/fi";
import { ApiError, api, getErrorMessage } from "@/lib/api";
import { parsePinyin } from "@/lib/pinyin";
import {
  type AnnotationItem,
  type DictionaryEntry,
  type Fragment,
  type MemoryRecord,
  type NovelMap,
  type PhraseAnnotation,
  isPhraseAnnotation,
} from "@/lib/types";

const NBSP = "\u00a0";
const MANUAL_READER_DRAFT_KEY = "annotator.manualReaderDraft";

// Evaluated at call time so background work (e.g. the dev-only provenance
// pass) never acts on a stale closure value. The devMode *state* below is
// still what render output keys off.
function isDevMode(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("dev") === "1";
}

type SecondaryPanel = "library" | "review" | "menu" | null;
type ViewMode = "reader" | "dictionary";

type PhraseContext = {
  key: string;
  text: string;
  pinyin: string;
  english: string;
};

type LookupTarget = {
  fragment: Fragment;
  phrase: PhraseContext | null;
  phraseIndex: number | null;
  // Paragraph location, for training-data logging: paragraphIndex selects the
  // segment, absoluteIndex is the fragment's character offset within it.
  paragraphIndex: number | null;
  absoluteIndex: number | null;
};

// A/B testable disambiguation models: g2pM (stock), g2pW (BERT), g2pC (the
// user's own fine-tuned g2pM weights), llm (Ollama-based adjudicator).
type AbModel = "g2pm" | "g2pw" | "g2pc" | "llm";

function modelLabel(m: AbModel): string {
  return m === "g2pw"
    ? "g2pW"
    : m === "g2pc"
      ? "g2pC"
      : m === "llm"
        ? "LLM"
        : "g2pM";
}

function segmentText(text: string) {
  const lines = text.split("\n");

  return lines.map((line, index) => ({
    blank: line.length === 0,
    text: index < lines.length - 1 ? `${line}\n` : line,
  }));
}

function fragmentKey(fragment: Fragment) {
  return `${fragment.cchar}::${fragment.pinyin}`;
}

function phraseLookupKey(phrase: string) {
  return `phrase::${phrase}`;
}

function getPhraseText(item: PhraseAnnotation) {
  return item.cchars.map((fragment) => fragment.cchar).join("").replaceAll("\n", "");
}

function getPhrasePinyin(item: PhraseAnnotation) {
  return item.cchars
    .map((fragment) => fragment.pinyin.trim())
    .filter((pinyin) => pinyin.length > 0 && pinyin !== NBSP)
    .join(" ");
}

function formatPinyin(pinyin: string) {
  return pinyin
    .split(" ")
    .filter((part) => part.length > 0)
    .map((part) => parsePinyin(part))
    .join(" ");
}

function isSelectableFragment(fragment: Fragment) {
  return (
    fragment.cchar.trim().length === 1 &&
    fragment.pinyin.trim().length > 0 &&
    fragment.pinyin !== NBSP
  );
}

function buildPhraseContext(item: PhraseAnnotation): PhraseContext | null {
  const text = getPhraseText(item).trim();

  if (!text) {
    return null;
  }

  return {
    key: phraseLookupKey(text),
    text,
    pinyin: getPhrasePinyin(item),
    english: item.english,
  };
}

function LookupEntryCard({
  entry,
  memoryToggle,
}: {
  entry: DictionaryEntry;
  memoryToggle?: { isInMemory: boolean; onToggle: () => void };
}) {
  return (
    <article className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-3">
        <h4 className="text-lg font-semibold text-slate-950">{entry.simplified}</h4>
        {entry.traditional && entry.traditional !== entry.simplified ? (
          <span className="rounded-full bg-slate-100 px-3 py-1 text-sm text-slate-600">
            {entry.traditional}
          </span>
        ) : null}
        <span className="rounded-full bg-sky-100 px-3 py-1 text-sm font-medium text-sky-800">
          {formatPinyin(entry.pinyin)}
        </span>
        {memoryToggle ? (
          <button
            type="button"
            onClick={memoryToggle.onToggle}
            className={`ml-auto flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-medium transition ${
              memoryToggle.isInMemory
                ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            {memoryToggle.isInMemory ? (
              <>
                <FiMinus className="shrink-0" aria-hidden="true" />
                In memory
              </>
            ) : (
              <>
                <FiPlus className="shrink-0" aria-hidden="true" />
                Add to memory
              </>
            )}
          </button>
        ) : null}
      </div>
      <p className="mt-3 text-sm leading-6 text-slate-700">{entry.english}</p>
    </article>
  );
}

function TopToast({
  message,
  tone = "neutral",
}: {
  message: string | null;
  tone?: "neutral" | "success" | "error";
}) {
  return (
    <div
      className={`pointer-events-none fixed inset-x-0 top-14 z-50 flex justify-center px-4 transition duration-200 ${
        message ? "translate-y-0 opacity-100" : "-translate-y-2 opacity-0"
      }`}
      aria-live="polite"
      aria-atomic="true"
    >
      <div
        className={`rounded-full px-4 py-2 text-sm font-medium text-white shadow-lg backdrop-blur ${
          tone === "success"
            ? "bg-emerald-700/90"
            : tone === "error"
              ? "bg-red-700/90"
              : "bg-slate-950/85"
        }`}
      >
        {message ?? ""}
      </div>
    </div>
  );
}

function VerticalProgressBar({
  progress,
  viewMode,
}: {
  progress: number;
  viewMode: ViewMode;
}) {
  return (
    <div className="fixed left-0 top-0 z-40 h-full w-1 bg-black/5">
      <div
        className={`w-full origin-top transition-[height,background-color] duration-200 ${
          viewMode === "reader" ? "bg-emerald-500" : "bg-sky-500"
        }`}
        style={{ height: `${progress}%` }}
      />
    </div>
  );
}

function ActionRailButton({
  label,
  icon,
  onClick,
  disabled = false,
  grouped = false,
}: {
  label: string;
  icon: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  grouped?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-reader-interactive="true"
      className={`flex items-center gap-3 px-3 py-2 text-sm font-semibold text-slate-800 backdrop-blur transition disabled:cursor-not-allowed disabled:opacity-45 ${
        grouped
          ? "rounded-[1.1rem] border border-transparent bg-transparent hover:bg-white/70"
          : "rounded-full border border-white/70 bg-white/88 shadow-lg hover:bg-white"
      }`}
    >
      <span className="text-base" aria-hidden="true">
        {icon}
      </span>
      <span className="hidden sm:inline">{label}</span>
    </button>
  );
}

function AddPhraseModal({
  fragments,
  pinyin,
  definition,
  notes,
  submitting,
  onPinyinChange,
  onDefinitionChange,
  onNotesChange,
  onSubmit,
  onCancel,
}: {
  fragments: import("@/lib/types").Fragment[];
  pinyin: string;
  definition: string;
  notes: string;
  submitting: boolean;
  onPinyinChange: (v: string) => void;
  onDefinitionChange: (v: string) => void;
  onNotesChange: (v: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const phraseText = fragments.map((f) => f.cchar).join('');

  return (
    <div className="flex flex-col gap-5 overflow-y-auto p-6">
      <div>
        <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-400">Phrase</p>
        <p className="text-3xl font-medium tracking-wide text-slate-900">{phraseText}</p>
      </div>

      <label className="block">
        <span className="text-sm font-medium text-slate-700">Pinyin</span>
        <input
          type="text"
          value={pinyin}
          onChange={(e) => onPinyinChange(e.target.value)}
          className="mt-1.5 w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm leading-6 text-slate-900 shadow-sm outline-none transition focus:border-sky-400 focus:bg-white"
          placeholder="e.g. ni3 hao3"
        />
      </label>

      <label className="block">
        <span className="text-sm font-medium text-slate-700">
          Definition <span className="text-rose-500">*</span>
        </span>
        <textarea
          value={definition}
          onChange={(e) => onDefinitionChange(e.target.value)}
          rows={3}
          className="mt-1.5 w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm leading-6 text-slate-900 shadow-sm outline-none transition focus:border-sky-400 focus:bg-white"
          placeholder="English meaning…"
        />
      </label>

      <label className="block">
        <span className="text-sm font-medium text-slate-700">Notes <span className="text-slate-400">(optional)</span></span>
        <textarea
          value={notes}
          onChange={(e) => onNotesChange(e.target.value)}
          rows={2}
          className="mt-1.5 w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm leading-6 text-slate-900 shadow-sm outline-none transition focus:border-sky-400 focus:bg-white"
          placeholder="Context, usage notes…"
        />
      </label>

      <div className="flex items-center justify-end gap-3 pt-1">
        <button
          type="button"
          onClick={onCancel}
          disabled={submitting}
          className="rounded-2xl border border-slate-200 px-5 py-2.5 text-sm font-medium text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onSubmit}
          disabled={submitting || definition.trim().length === 0}
          className="rounded-2xl bg-sky-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-sky-700 disabled:opacity-50"
        >
          {submitting ? 'Submitting…' : 'Add phrase'}
        </button>
      </div>
    </div>
  );
}

function SideActionRail({
  onOpenLibrary,
  onOpenMemory,
  onSaveMemory,
  onUndoMemory,
  onRedoMemory,
  onOpenMenu,
  canSaveMemory,
  savingMemory,
  canUndoMemory,
  canRedoMemory,
  bottomOffset,
}: {
  onOpenLibrary: () => void;
  onOpenMemory: () => void;
  onSaveMemory: () => void;
  onUndoMemory: () => void;
  onRedoMemory: () => void;
  onOpenMenu: () => void;
  canSaveMemory: boolean;
  savingMemory: boolean;
  canUndoMemory: boolean;
  canRedoMemory: boolean;
  bottomOffset: number;
}) {
  return (
    <div
      className="fixed right-3 z-40 flex flex-col items-end gap-2 sm:right-5"
      style={{ bottom: `calc(${bottomOffset}vh + 1rem)` }}
    >
      <ActionRailButton label="Library" icon={<FiBook />} onClick={onOpenLibrary} />
      <div className="flex flex-col gap-1 rounded-[1.75rem] border border-white/70 bg-white/88 p-1.5 shadow-lg backdrop-blur">
        <ActionRailButton
          label="Undo"
          icon={<FiRotateCcw />}
          onClick={onUndoMemory}
          disabled={!canUndoMemory}
          grouped
        />
        <ActionRailButton
          label="Redo"
          icon={<FiRotateCw />}
          onClick={onRedoMemory}
          disabled={!canRedoMemory}
          grouped
        />
        <ActionRailButton
          label={savingMemory ? "Saving…" : "Save memory"}
          icon={<FiSave />}
          onClick={onSaveMemory}
          disabled={!canSaveMemory || savingMemory}
          grouped
        />
        <ActionRailButton
          label="Load memory"
          icon={<FiBookmark />}
          onClick={onOpenMemory}
          grouped
        />
      </div>
      <ActionRailButton label="More" icon={<FiMenu />} onClick={onOpenMenu} />
    </div>
  );
}

function ChapterNavigation({
  chapterLabel,
  hasPrevious,
  hasNext,
  loading,
  onPrevious,
  onNext,
}: {
  chapterLabel?: string;
  hasPrevious: boolean;
  hasNext: boolean;
  loading: boolean;
  onPrevious: () => void;
  onNext: () => void;
}) {
  if (!hasPrevious && !hasNext) {
    return null;
  }

  return (
    <div className="space-y-3">
      {chapterLabel ? (
        <p className="text-center text-sm font-medium tracking-[0.08em] text-slate-500">
          end of chapter {chapterLabel}
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={onPrevious}
          disabled={!hasPrevious || loading}
          data-reader-interactive="true"
          className="rounded-full border border-slate-400/70 bg-white/50 px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-white/80 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Previous chapter
        </button>
        <button
          type="button"
          onClick={onNext}
          disabled={!hasNext || loading}
          data-reader-interactive="true"
          className="rounded-full border border-slate-400/70 bg-white/50 px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-white/80 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Next chapter
        </button>
      </div>
    </div>
  );
}

function ReaderHeader({
  hidden,
  onMenuOpen,
  paragraphCount,
  selectedCount,
  readerLabel,
}: {
  hidden: boolean;
  onMenuOpen: () => void;
  paragraphCount: number;
  selectedCount: number;
  readerLabel: string;
}) {
  return (
    <header
      className={`sticky top-3 z-20 mb-3 rounded-[1.6rem] border border-white/70 bg-white/70 px-3 py-3 shadow-sm backdrop-blur transition-transform duration-200 sm:top-4 sm:px-4 ${
        hidden ? "-translate-y-[calc(100%+1rem)]" : "translate-y-0"
      }`}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-slate-900">{readerLabel}</p>
          <p className="text-[0.7rem] uppercase tracking-[0.22em] text-slate-500">
            {paragraphCount} paragraphs · {selectedCount} saved
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={onMenuOpen}
            aria-label="Open reader menu"
            className="rounded-full border border-slate-200 bg-white/90 px-3 py-2 text-xs font-semibold text-slate-700 transition hover:border-sky-300 hover:bg-sky-50 hover:text-sky-700"
          >
            Menu
          </button>
        </div>
      </div>
    </header>
  );
}

function Overlay({
  children,
  label,
  onClose,
  fullHeight = false,
  layerClassName = "z-40",
  variant = "sheet",
}: {
  children: ReactNode;
  label: string;
  onClose: () => void;
  fullHeight?: boolean;
  layerClassName?: string;
  variant?: "sheet" | "popup";
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (panelRef.current === null) {
      return;
    }

    const panelElement = panelRef.current;

    panelElement.focus();

    function handleKeyDown(event: KeyboardEvent) {
      const activeElement = document.activeElement;

      if (
        !(activeElement instanceof Node) ||
        (activeElement !== panelElement && !panelElement.contains(activeElement))
      ) {
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== "Tab") {
        return;
      }

      const focusable = Array.from(
        panelElement.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => !element.hasAttribute("hidden"));

      if (focusable.length === 0) {
        event.preventDefault();
        panelElement.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (event.shiftKey && activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);

  return (
    <div
      className={`fixed inset-0 bg-slate-950/45 backdrop-blur-sm ${layerClassName} ${
        variant === "popup" ? "reader-popup-backdrop flex items-center justify-center p-4" : ""
      }`}
    >
      <button
        type="button"
        aria-label="Close panel"
        onClick={onClose}
        className="absolute inset-0"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={`z-10 mx-auto w-full overflow-hidden border border-white/10 bg-white shadow-2xl ${
          variant === "popup"
            ? "reader-popup-panel relative max-h-[85vh] max-w-2xl rounded-[2rem]"
            : `absolute inset-x-0 bottom-0 max-w-3xl rounded-t-[2rem] ${
                fullHeight ? "max-h-[92vh]" : "max-h-[80vh]"
              }`
        }`}
      >
        {children}
      </div>
    </div>
  );
}

export default function AnnotatorPage() {
  const [annotations, setAnnotations] = useState<AnnotationItem[][]>([]);
  // Dev-only: number of characters flagged as conflicts in the current
  // annotations (shown in the dev toolbar).
  const conflictCount = useMemo(
    () =>
      annotations.reduce(
        (total, segment) =>
          total +
          segment.reduce((n, item) => {
            const fragments = isPhraseAnnotation(item) ? item.cchars : [item];
            return (
              n + fragments.filter((f) => f.source === "conflict").length
            );
          }, 0),
        0,
      ),
    [annotations],
  );
  const [selectedFragments, setSelectedFragments] = useState<Fragment[]>([]);
  const [selectionHistory, setSelectionHistory] = useState<Fragment[][]>([]);
  const [selectionFuture, setSelectionFuture] = useState<Fragment[][]>([]);
  const [memoryCode, setMemoryCode] = useState(0);
  const [memoryCodeInput, setMemoryCodeInput] = useState("0");
  const [novels, setNovels] = useState<NovelMap>({});
  const [selectedNovel, setSelectedNovel] = useState("");
  const [selectedChapter, setSelectedChapter] = useState("");
  const [loadingNovels, setLoadingNovels] = useState(true);
  const [annotating, setAnnotating] = useState(false);
  const [loadingMemory, setLoadingMemory] = useState(false);
  const [savingMemory, setSavingMemory] = useState(false);
  const [loadingChapter, setLoadingChapter] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("reader");
  // Dev-only pinyin provenance highlights, enabled with ?dev=1 in the URL.
  // Underline marks characters whose reading came from the g2pM model or
  // conflicted with the dictionary (see api/polyphone.py). Read in an
  // effect, not the useState initializer, so the server render and the
  // first client render agree -- reading window.location during SSR
  // causes a hydration mismatch.
  const [devMode, setDevMode] = useState<boolean>(false);
  const [provenanceFailed, setProvenanceFailed] = useState<boolean>(false);
  const [provenanceRunning, setProvenanceRunning] = useState<boolean>(false);
  const [provenanceProvisioning, setProvenanceProvisioning] =
    useState<boolean>(false);
  // Dev-only A/B: which disambiguation model the provenance pass runs.
  const [abModel, setAbModel] = useState<AbModel>("g2pm");
  useEffect(() => {
    setDevMode(isDevMode());
  }, []);
  const [activeLookup, setActiveLookup] = useState<LookupTarget | null>(null);
  const [fragmentLookupEntries, setFragmentLookupEntries] = useState<DictionaryEntry[]>(
    [],
  );
  const [phraseLookupEntries, setPhraseLookupEntries] = useState<DictionaryEntry[]>([]);
  const [loadingLookup, setLoadingLookup] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [activePanel, setActivePanel] = useState<SecondaryPanel>(null);
  const [readerLabel, setReaderLabel] = useState("Open text to begin reading");
  const [headerHidden, setHeaderHidden] = useState(false);
  const [scrollProgress, setScrollProgress] = useState(0);
  const [actionRailVisible, setActionRailVisible] = useState(true);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [toastTone, setToastTone] = useState<"neutral" | "success" | "error">("neutral");
  const lookupRequestId = useRef(0);
  const previousViewModeRef = useRef<ViewMode>("reader");
  // Guards the dev-only background provenance pass against stale responses
  // when the user loads another text before it finishes.
  const provenanceRequestRef = useRef<number>(0);
  // AbortController for the in-flight provenance pass, so switching chapters
  // (or models) while g2pW is provisioning cancels the stale requests
  // instead of letting them pile up.
  const provenanceAbortRef = useRef<AbortController | null>(null);
  // Last successfully annotated source, so dev-mode curation actions
  // (priority / dismiss) can refresh the reader without new input.
  const lastSourceRef = useRef<{ text: string; label: string } | null>(null);
  const toastTimeoutRef = useRef<number | null>(null);
  const longPressTimeoutRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);
  const dragSelectActiveRef = useRef(false);
  const longPressOriginRef = useRef<{ fragment: Fragment; phrase: PhraseContext | null; phraseIndex: number | null } | null>(null);
  const [dragSelectFragments, setDragSelectFragments] = useState<Fragment[]>([]);
  const [addPhraseModalOpen, setAddPhraseModalOpen] = useState(false);
  const [addPhrasePinyin, setAddPhrasePinyin] = useState("");
  const [addPhraseDefinition, setAddPhraseDefinition] = useState("");
  const [addPhraseNotes, setAddPhraseNotes] = useState("");
  const [addPhraseSubmitting, setAddPhraseSubmitting] = useState(false);
  const [splitBottomPct, setSplitBottomPct] = useState(40);
  const [isDividerDragging, setIsDividerDragging] = useState(false);
  const [splitTapMode, setSplitTapMode] = useState<'lookup' | 'memory'>('lookup');
  const dividerLongPressRef = useRef<number | null>(null);
  const dividerDragActiveRef = useRef(false);
  const dividerDragStartRef = useRef<{ y: number; height: number } | null>(null);
  const updateProgress = useCallback(() => {
    const scrollTop = window.scrollY;
    const scrollHeight =
      document.documentElement.scrollHeight - window.innerHeight;

    if (scrollHeight <= 0) {
      setScrollProgress(0);
      return;
    }

    setScrollProgress(Math.min(100, Math.max(0, (scrollTop / scrollHeight) * 100)));
  }, []);

  const resetLookupState = useCallback(() => {
    lookupRequestId.current += 1;
    setActiveLookup(null);
    setFragmentLookupEntries([]);
    setPhraseLookupEntries([]);
    setLoadingLookup(false);
    setLookupError(null);
  }, []);

  useEffect(() => {
    async function loadNovels() {
      try {
        const result = await api.get<NovelMap>("/novel/list");
        setNovels(result);
      } catch (error) {
        setErrorMessage(getErrorMessage(error));
      } finally {
        setLoadingNovels(false);
      }
    }

    void loadNovels();
  }, []);

  useEffect(() => {
    let lastScrollY = window.scrollY;

    function handleScroll() {
      const nextScrollY = window.scrollY;
      const scrollingDown = nextScrollY > lastScrollY;

      if (Math.abs(nextScrollY - lastScrollY) > 2) {
        setActionRailVisible(false);
      }

      if (nextScrollY < 24) {
        setHeaderHidden(false);
      } else if (scrollingDown && nextScrollY - lastScrollY > 4) {
        setHeaderHidden(true);
      } else if (!scrollingDown && lastScrollY - nextScrollY > 4) {
        setHeaderHidden(false);
      }

      lastScrollY = nextScrollY;
    }

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  useEffect(() => {
    const resizeOptions: boolean | AddEventListenerOptions = { passive: true };

    window.addEventListener("scroll", updateProgress, { passive: true });
    window.addEventListener("resize", updateProgress, resizeOptions);
    return () => {
      window.removeEventListener("scroll", updateProgress);
      window.removeEventListener("resize", updateProgress, resizeOptions);
    };
  }, [updateProgress]);

  useEffect(() => {
    if (previousViewModeRef.current === viewMode) {
      return;
    }

    previousViewModeRef.current = viewMode;

    setToastTone("neutral");
    setToastMessage(
      viewMode === "reader"
        ? "Reader Mode: Tap characters to toggle recognition."
        : "Dictionary Mode: Tap phrases to view definitions.",
    );

    if (toastTimeoutRef.current) {
      window.clearTimeout(toastTimeoutRef.current);
    }

    toastTimeoutRef.current = window.setTimeout(() => setToastMessage(null), 2200);
    return () => {
      if (toastTimeoutRef.current) {
        window.clearTimeout(toastTimeoutRef.current);
      }
    };
  }, [viewMode]);

  const showToast = useCallback((message: string, tone: "neutral" | "success" | "error" = "neutral") => {
    setToastTone(tone);
    setToastMessage(message);

    if (toastTimeoutRef.current) {
      window.clearTimeout(toastTimeoutRef.current);
    }

    toastTimeoutRef.current = window.setTimeout(() => setToastMessage(null), 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimeoutRef.current) {
        window.clearTimeout(toastTimeoutRef.current);
      }

      if (longPressTimeoutRef.current) {
        window.clearTimeout(longPressTimeoutRef.current);
      }

      if (dividerLongPressRef.current) {
        window.clearTimeout(dividerLongPressRef.current);
      }
    };
  }, []);

  const selectedKeys = useMemo(
    () => new Set(selectedFragments.map(fragmentKey)),
    [selectedFragments],
  );

  const selectionsEqual = useCallback((left: Fragment[], right: Fragment[]) => {
    if (left.length !== right.length) {
      return false;
    }

    return left.every((fragment, index) => {
      const candidate = right[index];
      return (
        candidate !== undefined &&
        fragment.cchar === candidate.cchar &&
        fragment.pinyin === candidate.pinyin
      );
    });
  }, []);

  const commitSelection = useCallback(
    (nextSelection: Fragment[]) => {
      if (selectionsEqual(selectedFragments, nextSelection)) {
        return;
      }

      setSelectionHistory((current) => [...current, selectedFragments]);
      setSelectionFuture([]);
      setSelectedFragments(nextSelection);
    },
    [selectedFragments, selectionsEqual],
  );

  function clearLongPressTimeout() {
    if (longPressTimeoutRef.current) {
      window.clearTimeout(longPressTimeoutRef.current);
      longPressTimeoutRef.current = null;
    }
  }

  function handleDividerPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    const startY = event.clientY;
    const startHeight = splitBottomPct;

    if (dividerLongPressRef.current) {
      window.clearTimeout(dividerLongPressRef.current);
    }

    dividerLongPressRef.current = window.setTimeout(() => {
      dividerDragActiveRef.current = true;
      dividerDragStartRef.current = { y: startY, height: startHeight };
      setIsDividerDragging(true);
    }, 300);
  }

  function handleDividerPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (!dividerDragActiveRef.current || !dividerDragStartRef.current) {
      return;
    }

    // Dragging up (negative deltaY) makes the bottom panel taller.
    const deltaY = event.clientY - dividerDragStartRef.current.y;
    const deltaPercent = (deltaY / window.innerHeight) * 100;
    const nextHeight = dividerDragStartRef.current.height - deltaPercent;

    // Hide the panel if dragged below the dismiss threshold.
    if (nextHeight < 12) {
      dividerDragActiveRef.current = false;
      dividerDragStartRef.current = null;
      setIsDividerDragging(false);
      resetLookupState();
      return;
    }

    setSplitBottomPct(Math.min(75, nextHeight));
  }

  function handleDividerPointerUp() {
    if (dividerLongPressRef.current) {
      window.clearTimeout(dividerLongPressRef.current);
      dividerLongPressRef.current = null;
    }

    dividerDragActiveRef.current = false;
    dividerDragStartRef.current = null;
    setIsDividerDragging(false);
  }

  function beginLongPress(fragment: Fragment, phrase: PhraseContext | null, phraseIndex: number | null = null) {
    clearLongPressTimeout();
    longPressTriggeredRef.current = false;
    dragSelectActiveRef.current = false;
    longPressOriginRef.current = { fragment, phrase, phraseIndex };

    longPressTimeoutRef.current = window.setTimeout(() => {
      longPressTriggeredRef.current = true;
      dragSelectActiveRef.current = true;
      setDragSelectFragments([fragment]);
    }, 450);
  }

  function clearDragSelect() {
    dragSelectActiveRef.current = false;
    longPressOriginRef.current = null;
    setDragSelectFragments([]);
  }

  function handleFragmentPointerMove(event: React.PointerEvent<HTMLButtonElement>) {
    if (!dragSelectActiveRef.current) {
      // Not in drag-select mode: any movement cancels the long-press timer
      clearLongPressTimeout();
      return;
    }

    // Drag-select mode: find the character button under the pointer and
    // accumulate it if it has fragment data attributes.
    const el = document.elementFromPoint(event.clientX, event.clientY);
    const btn = el instanceof HTMLElement ? el.closest('button[data-fragment-cchar]') : null;
    if (!btn) return;

    const cchar = btn.getAttribute('data-fragment-cchar');
    const pinyin = btn.getAttribute('data-fragment-pinyin');
    if (!cchar || pinyin === null) return;

    setDragSelectFragments((current) => {
      if (current.some((f) => f.cchar === cchar && f.pinyin === pinyin)) {
        return current;
      }
      return [...current, { cchar, pinyin }];
    });
  }

  function handleFragmentPointerUp(
    fragment: Fragment,
    phrase: PhraseContext | null,
    phraseIndex: number | null = null,
    paragraphIndex: number | null = null,
    absoluteIndex: number | null = null,
  ) {
    clearLongPressTimeout();

    if (!dragSelectActiveRef.current) {
      // Normal tap — onClick handles it.
      return;
    }

    // Snapshot the current drag selection synchronously via the ref-backed
    // state, then call all setters outside of any updater function so React
    // Strict Mode / concurrent rendering cannot trigger duplicate side-effects.
    dragSelectActiveRef.current = false;
    longPressOriginRef.current = null;

    setDragSelectFragments((current) => {
      const fragments = current.length === 0 ? [fragment] : current;

      if (fragments.length >= 2) {
        const joinedPinyin = fragments
          .map((f) => f.pinyin.trim())
          .filter((p) => p.length > 0 && p !== '\u00a0')
          .join(' ');
        // Schedule modal-open outside this updater to avoid side-effects in
        // a potentially double-invoked updater (React Strict Mode).
        setTimeout(() => {
          setAddPhrasePinyin(joinedPinyin);
          setAddPhraseDefinition('');
          setAddPhraseNotes('');
          setAddPhraseModalOpen(true);
        }, 0);
      } else {
        // Single fragment — fall through to normal long-press lookup.
        setTimeout(() => void inspectLookup(fragment, phrase, phraseIndex, paragraphIndex, absoluteIndex), 0);
      }

      return fragments;
    });
  }

  function handleFragmentPointerCancel() {
    clearLongPressTimeout();
    // Only cancel drag-select on a hard cancel (pointercancel), not on
    // pointerleave, which fires for every character the pointer crosses.
    clearDragSelect();
  }

  function handleFragmentPointerLeave() {
    if (!dragSelectActiveRef.current) {
      // Not in drag-select mode: treat same as cancel (stop the long-press timer).
      clearLongPressTimeout();
    }
    // In drag-select mode: intentionally do nothing — we keep accumulating
    // fragments until pointerup or pointercancel.
  }

  async function handleAddPhraseSubmit(
    simplified: string,
    pinyin: string,
    english: string,
    notes: string,
  ) {
    setAddPhraseSubmitting(true);
    try {
      await api.post('/entry/custom', { simplified, traditional: simplified, pinyin, english, ...(notes.trim() ? { notes } : {}) });
      showToast('Custom phrase added.', 'success');
      setAddPhraseModalOpen(false);
      clearDragSelect();
    } catch (error) {
      showToast(getErrorMessage(error), 'neutral');
    } finally {
      setAddPhraseSubmitting(false);
    }
  }

  function openPanel(panel: Exclude<SecondaryPanel, null>) {
    resetLookupState();
    setActionRailVisible(false);
    setActivePanel((current) => (current === panel ? null : panel));
  }

  function switchViewMode(nextMode: ViewMode) {
    setViewMode(nextMode);
    resetLookupState();
    updateProgress();
  }

  function toggleViewMode() {
    switchViewMode(viewMode === "reader" ? "dictionary" : "reader");
  }

  function toggleActionRailFromSurface(target: EventTarget | null) {
    if (!(target instanceof HTMLElement)) {
      return;
    }

    if (target.closest("[data-reader-interactive='true']")) {
      return;
    }

    setActionRailVisible((current) => !current);
  }

  const chapterList = selectedNovel ? (novels[selectedNovel] ?? []) : [];
  const chapterIndex = chapterList.indexOf(selectedChapter);
  const previousChapter =
    chapterIndex > 0 ? chapterList[chapterIndex - 1] : null;
  const nextChapter =
    chapterIndex >= 0 && chapterIndex < chapterList.length - 1
      ? chapterList[chapterIndex + 1]
      : null;

  // Dev-only (?dev=1): run the provenance pass in the background
  // and swap the highlights in when it finishes. Adds provenance flags on
  // top of the fast pass; a stale response must never overwrite a newer
  // annotation. isDevMode() is read live so this never depends on a stale
  // closure. `model` selects the disambiguation model for A/B testing
  // (AbModel).
  const runProvenancePass = useCallback(
    async (sourceText: string, model: AbModel = "g2pm") => {
      if (!isDevMode()) {
        return;
      }
      // Cancel any in-flight pass: switching chapters (or models) while a
      // slow g2pW pass is running should drop the stale work, not pile up
      // behind it.
      provenanceAbortRef.current?.abort();
      const controller = new AbortController();
      provenanceAbortRef.current = controller;
      const requestId = ++provenanceRequestRef.current;
      setProvenanceRunning(true);
      setProvenanceProvisioning(false);
      try {
        const segments = segmentText(sourceText);
        const provenanceResults = await Promise.all(
          segments.map((segment) =>
            segment.blank
              ? Promise.resolve([])
              : api.post<AnnotationItem[]>(
                  "/annotate/provenance",
                  {
                    text: segment.text,
                    model,
                  },
                  { signal: controller.signal },
                ),
          ),
        );
        if (provenanceRequestRef.current === requestId) {
          setAnnotations(provenanceResults);
        }
      } catch (error) {
        // Aborted passes are expected (chapter/model switch); never surface
        // them as failures.
        if (controller.signal.aborted) {
          return;
        }
        // Surface the failure in the dev legend: a silent all-dict
        // result is indistinguishable from "no conflicts" otherwise.
        // A 503 with status "provisioning" means g2pW is still downloading
        // in the background -- show progress, not an error.
        if (provenanceRequestRef.current === requestId) {
          const details =
            error instanceof ApiError
              ? (error.details as { status?: string } | null)
              : null;
          if (
            error instanceof ApiError &&
            error.status === 503 &&
            details?.status === "provisioning"
          ) {
            setProvenanceProvisioning(true);
            // Poll until the model is ready. The backend flips to
            // "unavailable" (not "provisioning") if the background load
            // fails, so this terminates; chapter/model switches bump the
            // request id and stop the polling.
            window.setTimeout(() => {
              if (
                provenanceRequestRef.current === requestId &&
                !controller.signal.aborted &&
                isDevMode()
              ) {
                void runProvenancePass(sourceText, model);
              }
            }, 5000);
          } else {
            setProvenanceFailed(true);
          }
        }
      } finally {
        if (provenanceRequestRef.current === requestId) {
          setProvenanceRunning(false);
        }
      }
    },
    [],
  );

  // Dev-only A/B toggle: switch the disambiguation model and re-run the
  // provenance pass on the current text.
  const switchAbModel = useCallback(
    (model: AbModel) => {
      setAbModel(model);
      setProvenanceFailed(false);
      setProvenanceProvisioning(false);
      const source = lastSourceRef.current;
      if (source) {
        void runProvenancePass(source.text, model);
      }
    },
    [runProvenancePass],
  );

  const annotateSource = useCallback(
    async (sourceText: string, nextReaderLabel = "Pasted text") => {
      if (!sourceText.trim()) {
        setAnnotations([]);
        setReaderLabel("Open text to begin reading");
        setScrollProgress(0);
        resetLookupState();
        return;
      }

      setAnnotating(true);
      setErrorMessage(null);
      setProvenanceFailed(false);
      setProvenanceProvisioning(false);
      // Drop any in-flight provenance pass from the previous text.
      provenanceAbortRef.current?.abort();
      resetLookupState();

      try {
        const segments = segmentText(sourceText);
        const results = await Promise.all(
          segments.map((segment) =>
            segment.blank
              ? Promise.resolve([])
              : api.post<AnnotationItem[]>("/annotate", { text: segment.text }),
          ),
        );

        setAnnotations(results);
        setReaderLabel(nextReaderLabel);
        showToast("Annotation complete.", "success");
        setActivePanel(null);
        lastSourceRef.current = { text: sourceText, label: nextReaderLabel };

        void runProvenancePass(sourceText, abModel);
      } catch (error) {
        setErrorMessage(getErrorMessage(error));
      } finally {
        setAnnotating(false);
      }
    },
    [abModel, resetLookupState, runProvenancePass, showToast],
  );

  // Training-data logging: the paragraph text the model saw plus the judged
  // character's offset within it. The backend validates
  // context[contextIndex] === fragment.cchar and skips misaligned rows, so
  // this returns null unless the paragraph reconstructs cleanly.
  function getTrainingContext(): {
    context: string;
    contextIndex: number;
  } | null {
    const lookup = activeLookup;
    if (
      !lookup ||
      lookup.paragraphIndex == null ||
      lookup.absoluteIndex == null
    ) {
      return null;
    }
    const source = lastSourceRef.current;
    if (!source) {
      return null;
    }
    const segments = segmentText(source.text);
    const segment = segments[lookup.paragraphIndex];
    if (!segment || segment.blank) {
      return null;
    }
    const context = segment.text;
    const contextIndex = lookup.absoluteIndex;
    if (contextIndex < 0 || contextIndex >= context.length) {
      return null;
    }
    if (context[contextIndex] !== lookup.fragment.cchar) {
      return null;
    }
    return { context, contextIndex };
  }

  const curatePriority = useCallback(
    async (
      phraseText: string,
      charIndex: number,
      suggested: string,
      context: string | null,
      contextIndex: number | null,
    ) => {
      try {
        const result = await api.post<{
          ok: boolean;
          via: string;
          pinyin: string;
          already?: boolean;
        }>("/annotate/curate", {
          phrase: phraseText,
          char_index: charIndex,
          suggested_pinyin: suggested,
          model: abModel,
          // Training-data logging: paragraph context for g2pM fine-tuning.
          ...(context !== null && contextIndex !== null
            ? { context, context_index: contextIndex }
            : {}),
        });
        showToast(
          result.already
            ? "Already saved — nothing to do."
            : `Saved as ${result.via}: ${formatPinyin(result.pinyin)}`,
          "success",
        );
        // The dictionary changed on the backend; re-running the provenance
        // pass is enough — it returns full annotations (readings + flags),
        // so no full re-annotate is needed.
        resetLookupState();
        const source = lastSourceRef.current;
        if (source) {
          await runProvenancePass(source.text, abModel);
        }
      } catch (error) {
        showToast(getErrorMessage(error), "error");
      }
    },
    [abModel, resetLookupState, runProvenancePass, showToast],
  );

  const dismissSuggestion = useCallback(
    async (
      char: string,
      dictPinyin: string,
      suggested: string,
      prevChar: string,
      nextChar: string,
      context: string | null,
      contextIndex: number | null,
    ) => {
      try {
        await api.post("/annotate/dismiss", {
          char,
          dict_pinyin: dictPinyin,
          suggested_pinyin: suggested,
          prev_char: prevChar,
          next_char: nextChar,
          model: abModel,
          // Training-data logging: paragraph context for g2pM fine-tuning.
          ...(context !== null && contextIndex !== null
            ? { context, context_index: contextIndex }
            : {}),
        });
        showToast(
          "Marked as wrong — won't flag it in this context again.",
          "success",
        );
        resetLookupState();
        // Readings didn't change; only the flags need recomputing.
        const source = lastSourceRef.current;
        if (source) {
          await runProvenancePass(source.text, abModel);
        }
      } catch (error) {
        showToast(getErrorMessage(error), "error");
      }
    },
    [abModel, resetLookupState, runProvenancePass, showToast],
  );

  useEffect(() => {
    const pendingDraft = window.sessionStorage.getItem(MANUAL_READER_DRAFT_KEY);

    if (!pendingDraft) {
      return;
    }

    window.sessionStorage.removeItem(MANUAL_READER_DRAFT_KEY);

    try {
      const parsed = JSON.parse(pendingDraft) as { text?: string; label?: string };
      const nextText = parsed.text?.trim() ?? "";

      if (!nextText) {
        return;
      }

      const timeoutId = window.setTimeout(() => {
        setSelectedNovel("");
        setSelectedChapter("");
        void annotateSource(nextText, parsed.label?.trim() || "Manual text");
      }, 0);

      return () => window.clearTimeout(timeoutId);
    } catch {
      const timeoutId = window.setTimeout(() => {
        setErrorMessage("Could not open the saved manual text draft.");
      }, 0);

      return () => window.clearTimeout(timeoutId);
    }
  }, [annotateSource]);

  async function fetchDictionaryEntries(phrase: string) {
    try {
      const params = new URLSearchParams({ phrase });
      return await api.get<DictionaryEntry[]>(`/entry?${params.toString()}`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        return [];
      }

      throw error;
    }
  }

  async function inspectLookup(
    fragment: Fragment,
    phrase: PhraseContext | null,
    phraseIndex: number | null = null,
    paragraphIndex: number | null = null,
    absoluteIndex: number | null = null,
  ) {
    setActivePanel(null);
    setActiveLookup({ fragment, phrase, phraseIndex, paragraphIndex, absoluteIndex });
    setFragmentLookupEntries([]);
    setPhraseLookupEntries([]);
    setLoadingLookup(true);
    setLookupError(null);

    const requestId = lookupRequestId.current + 1;
    lookupRequestId.current = requestId;

    try {
      const phraseText =
        phrase && phrase.text !== fragment.cchar ? phrase.text : null;

      const [fragmentResult, phraseResult] = await Promise.allSettled([
        fetchDictionaryEntries(fragment.cchar),
        phraseText ? fetchDictionaryEntries(phraseText) : Promise.resolve([]),
      ]);

      if (lookupRequestId.current !== requestId) {
        return;
      }

      let nextError: string | null = null;

      if (fragmentResult.status === "fulfilled") {
        setFragmentLookupEntries(fragmentResult.value);
      } else {
        nextError = getErrorMessage(fragmentResult.reason);
        setFragmentLookupEntries([]);
      }

      if (phraseResult.status === "fulfilled") {
        setPhraseLookupEntries(phraseResult.value);
      } else {
        nextError ??= getErrorMessage(phraseResult.reason);
        setPhraseLookupEntries([]);
      }

      setLookupError(nextError);
      setLoadingLookup(false);
    } catch (error) {
      if (lookupRequestId.current !== requestId) {
        return;
      }

      setFragmentLookupEntries([]);
      setPhraseLookupEntries([]);
      setLookupError(getErrorMessage(error));
      setLoadingLookup(false);
    }
  }

  function toggleFragments(fragments: Fragment[]) {
    const selectableFragments = fragments.filter(isSelectableFragment);

    if (selectableFragments.length === 0) {
      return;
    }

    const selected = new Set(selectedFragments.map(fragmentKey));
    const targetKeys = selectableFragments.map(fragmentKey);
    const everySelected = targetKeys.every((key) => selected.has(key));

    if (everySelected) {
      const removalKeys = new Set(targetKeys);
      commitSelection(
        selectedFragments.filter((fragment) => !removalKeys.has(fragmentKey(fragment))),
      );
      return;
    }

    const next = [...selectedFragments];

    selectableFragments.forEach((fragment) => {
      const key = fragmentKey(fragment);

      if (!selected.has(key)) {
        selected.add(key);
        next.push(fragment);
      }
    });

    commitSelection(next);
  }

  function undoSelection() {
    const previousSelection = selectionHistory[selectionHistory.length - 1];

    if (!previousSelection) {
      return;
    }

    setSelectionHistory((current) => current.slice(0, -1));
    setSelectionFuture((current) => [selectedFragments, ...current]);
    setSelectedFragments(previousSelection);
  }

  function redoSelection() {
    const [nextSelection, ...remainingFuture] = selectionFuture;

    if (!nextSelection) {
      return;
    }

    setSelectionHistory((current) => [...current, selectedFragments]);
    setSelectionFuture(remainingFuture);
    setSelectedFragments(nextSelection);
  }

  function handleFragmentPress(
    fragment: Fragment,
    phrase: PhraseContext | null,
    phraseIndex: number | null = null,
    paragraphIndex: number | null = null,
    absoluteIndex: number | null = null,
  ) {
    // Dev mode: a single tap always opens the lookup panel (for curation)
    // instead of toggling pinyin visibility.
    if (isDevMode()) {
      void inspectLookup(fragment, phrase, phraseIndex, paragraphIndex, absoluteIndex);
      return;
    }

    // When the split-screen is open, use splitTapMode to decide behaviour.
    if (activeLookup !== null) {
      if (splitTapMode === 'lookup') {
        void inspectLookup(fragment, phrase, phraseIndex, paragraphIndex, absoluteIndex);
      } else {
        toggleFragments([fragment]);
      }
      return;
    }

    if (viewMode === "reader") {
      toggleFragments([fragment]);
      return;
    }

    void inspectLookup(fragment, phrase, phraseIndex, paragraphIndex, absoluteIndex);
  }

  function handlePhrasePress(item: PhraseAnnotation) {
    toggleFragments(item.cchars);
  }

  async function loadChapter(novelName: string, chapter: string) {
    if (!novelName || !chapter) {
      return;
    }

    setLoadingChapter(true);
    setErrorMessage(null);
    setScrollProgress(0);
    setSelectedNovel(novelName);
    setSelectedChapter(chapter);

    try {
      const params = new URLSearchParams({
        novelName,
        chapter,
      });
      const response = await api.get<{ text: string }>(
        `/novel?${params.toString()}`,
      );
      await annotateSource(response.text, `${novelName} · ${chapter}`);
      showToast("Chapter loaded and annotated.", "success");
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setLoadingChapter(false);
    }
  }

  async function handleChapterLoad() {
    if (!selectedNovel || !selectedChapter) {
      return;
    }

    await loadChapter(selectedNovel, selectedChapter);
  }

  async function handleMemoryLoad() {
    if (!memoryCodeInput.trim()) {
      return;
    }

    setLoadingMemory(true);
    setErrorMessage(null);

    try {
      const params = new URLSearchParams({ code: memoryCodeInput.trim() });
      const response = await api.get<MemoryRecord>(
        `/memory/fetch?${params.toString()}`,
      );
      setMemoryCode(response.code);
      setMemoryCodeInput(String(response.code));
      commitSelection(response.fragments);
      showToast(`Loaded memory ${response.code}.`, "success");
      setActivePanel(null);
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setLoadingMemory(false);
    }
  }

  async function handleMemorySave() {
    if (selectedFragments.length === 0) {
      return;
    }

    setSavingMemory(true);
    setErrorMessage(null);

    try {
      const response = await api.post<MemoryRecord>("/memory/save", {
        fragments: selectedFragments,
      });
      setMemoryCode(response.code);
      setMemoryCodeInput(String(response.code));
      showToast(`Saved ${selectedFragments.length} fragment(s).`, "success");

      if (activePanel === "review") {
        setActivePanel(null);
      }
    } catch (error) {
      setErrorMessage(getErrorMessage(error));
    } finally {
      setSavingMemory(false);
    }
  }

  function renderFragment(
    fragment: Fragment,
    key: string,
    {
      inPhrase = false,
      phrase = null,
      phraseIndex,
      paragraphIndex = null,
      absoluteIndex = null,
    }: {
      inPhrase?: boolean;
      phrase?: PhraseContext | null;
      phraseIndex?: number;
      paragraphIndex?: number | null;
      absoluteIndex?: number | null;
    } = {},
  ) {
    const selected = selectedKeys.has(fragmentKey(fragment));
    const lookupSelected =
      activeLookup !== null &&
      activeLookup.fragment.cchar === fragment.cchar &&
      activeLookup.fragment.pinyin === fragment.pinyin;
    const dragSelected = dragSelectFragments.some(
      (f) => f.cchar === fragment.cchar && f.pinyin === fragment.pinyin,
    );

    if (!isSelectableFragment(fragment)) {
      return (
        <span
          key={key}
          data-reader-interactive="true"
          className="inline-flex min-w-[1.35em] flex-col items-center px-0 py-0"
        >
          <span className="min-h-4 text-[0.72rem] leading-4 opacity-0">.</span>
          <span className="reader-punctuation text-[1.4rem] leading-7 text-slate-700">
            {fragment.cchar}
          </span>
        </span>
      );
    }

    const hidePinyin = viewMode === "reader" && selected;
    const fragmentToneClass = viewMode === "reader" ? "text-slate-800" : "text-slate-900";
    const highlighted = lookupSelected || dragSelected;
    const pinyinSource = fragment.source ?? "dict";
    const devSourceClass =
      devMode && pinyinSource !== "dict"
        ? pinyinSource === "g2pm"
          ? "underline decoration-emerald-500 decoration-2 underline-offset-[6px]"
          : "underline decoration-amber-500 decoration-2 underline-offset-[6px]"
        : "";

    return (
      <button
        key={key}
        type="button"
        data-reader-interactive="true"
        data-lookup-selected={lookupSelected ? 'true' : 'false'}
        data-fragment-cchar={fragment.cchar}
        data-fragment-pinyin={fragment.pinyin}
        data-pinyin-source={pinyinSource}
        onPointerDown={() => beginLongPress(fragment, phrase, phraseIndex ?? null)}
        onPointerUp={() => handleFragmentPointerUp(fragment, phrase, phraseIndex ?? null, paragraphIndex, absoluteIndex)}
        onPointerMove={handleFragmentPointerMove}
        onPointerLeave={handleFragmentPointerLeave}
        onPointerCancel={handleFragmentPointerCancel}
        onContextMenu={(event) => event.preventDefault()}
        onClick={(event) => {
          if (inPhrase) {
            event.stopPropagation();
          }

          if (longPressTriggeredRef.current) {
            longPressTriggeredRef.current = false;
            return;
          }

          handleFragmentPress(fragment, phrase, phraseIndex ?? null, paragraphIndex, absoluteIndex);
        }}
        className={`flex min-w-[1.35em] flex-col items-center bg-transparent px-0 py-0 text-center transition ${fragmentToneClass} ${
          highlighted ? "rounded-md bg-sky-100/70 text-sky-900" : ""
        }`}
      >
        {devMode && pinyinSource === "conflict" && fragment.suggested_pinyin ? (
          <span
            className={`text-[0.62rem] font-semibold leading-3 text-amber-600 ${hidePinyin ? "invisible" : ""}`}
            title={`g2pM suggests ${formatPinyin(fragment.suggested_pinyin)} instead of ${formatPinyin(fragment.pinyin)} — tap for details`}
          >
            {formatPinyin(fragment.suggested_pinyin)}
          </span>
        ) : null}
        <span
          className={`min-h-4 text-[0.72rem] leading-4 ${hidePinyin ? "invisible" : "text-sky-700"}`}
        >
          {formatPinyin(fragment.pinyin)}
        </span>
        <span className={`reader-character text-[1.4rem] font-medium leading-7 ${devSourceClass}`}>
          {fragment.cchar}
        </span>
      </button>
    );
  }

  // Character offset of the item at `index` within paragraph
  // `paragraphIndex`, for training-data logging. The backend consumes the
  // segment text sequentially, so walking the annotations reconstructs the
  // model's input 1:1.
  function paragraphCharOffset(paragraphIndex: number, index: number): number {
    const items = annotations[paragraphIndex] ?? [];
    let offset = 0;
    for (let i = 0; i < index && i < items.length; i++) {
      const prev = items[i];
      offset += isPhraseAnnotation(prev) ? prev.cchars.length : prev.cchar.length;
    }
    return offset;
  }

  function renderAnnotationItem(item: AnnotationItem, index: number, paragraphIndex: number) {
    if (!isPhraseAnnotation(item)) {
      return renderFragment(item, `fragment-${index}`, {
        paragraphIndex,
        absoluteIndex: paragraphCharOffset(paragraphIndex, index),
      });
    }

    const phrase = buildPhraseContext(item);
    const selectableFragments = item.cchars.filter(isSelectableFragment);
    const phraseSelected = activeLookup?.phrase?.key === phrase?.key;
    const baseOffset = paragraphCharOffset(paragraphIndex, index);

    if (viewMode === "reader") {
      return (
        <div
          key={`phrase-${index}`}
          data-reader-interactive="true"
          role={selectableFragments.length > 0 ? "button" : undefined}
          tabIndex={selectableFragments.length > 0 ? 0 : undefined}
          onClick={
            selectableFragments.length > 0
              ? () => handlePhrasePress(item)
              : undefined
          }
          onKeyDown={(event) => {
            if (
              selectableFragments.length > 0 &&
              (event.key === "Enter" || event.key === " ")
            ) {
              event.preventDefault();
              handlePhrasePress(item);
            }
          }}
          title={item.english}
          className={`inline-flex flex-wrap items-end gap-0 rounded-md transition ${
            phraseSelected ? 'bg-sky-100/65' : ''
          }`}
        >
          {item.cchars.map((fragment, fragmentIndex) =>
            renderFragment(fragment, `phrase-${index}-${fragmentIndex}`, {
              inPhrase: true,
              phrase,
              phraseIndex: fragmentIndex,
              paragraphIndex,
              absoluteIndex: baseOffset + fragmentIndex,
            }),
          )}
        </div>
      );
    }

    return (
      <div
        key={`phrase-${index}`}
        data-reader-interactive="true"
        role={selectableFragments.length > 0 ? "button" : undefined}
        tabIndex={selectableFragments.length > 0 ? 0 : undefined}
        onClick={() => {
          const fragment = selectableFragments[0];

          if (fragment) {
            // Phrase taps open the phrase-level context while defaulting the
            // fragment detail to the first selectable character.
            handleFragmentPress(fragment, phrase, item.cchars.indexOf(fragment),
              paragraphIndex, baseOffset + item.cchars.indexOf(fragment));
          }
        }}
        onKeyDown={(event) => {
          if (
            selectableFragments.length > 0 &&
            (event.key === "Enter" || event.key === " ")
          ) {
            event.preventDefault();
            const fragment = selectableFragments[0];

            if (fragment) {
              handleFragmentPress(fragment, phrase, item.cchars.indexOf(fragment),
                paragraphIndex, baseOffset + item.cchars.indexOf(fragment));
            }
          }
        }}
        title={item.english}
        className={`inline-flex cursor-pointer flex-wrap items-end gap-0 rounded-md border border-transparent px-0 py-0 transition-colors ${
          phraseSelected
            ? "bg-sky-100/65"
            : "bg-sky-50/25 hover:bg-sky-100/45 active:bg-sky-100/60"
        }`}
      >
        {item.cchars.map((fragment, fragmentIndex) =>
          renderFragment(fragment, `phrase-${index}-${fragmentIndex}`, {
            inPhrase: true,
            phrase,
            phraseIndex: fragmentIndex,
            paragraphIndex,
            absoluteIndex: baseOffset + fragmentIndex,
          }),
        )}
      </div>
    );
  }

  const chapterNavigationProps: Parameters<typeof ChapterNavigation>[0] = {
    hasPrevious: previousChapter !== null,
    hasNext: nextChapter !== null,
    loading: loadingChapter || annotating,
    onPrevious: () => {
      if (selectedNovel && previousChapter) {
        void loadChapter(selectedNovel, previousChapter);
      }
    },
    onNext: () => {
      if (selectedNovel && nextChapter) {
        void loadChapter(selectedNovel, nextChapter);
      }
    },
  };

  return (
    <div
      className={`min-h-screen transition-colors duration-300 ${
        viewMode === "reader" ? "bg-[#fdf6e3]" : "bg-slate-100"
      }`}
    >
      <VerticalProgressBar progress={scrollProgress} viewMode={viewMode} />
      <TopToast message={toastMessage} tone={toastTone} />

      <div
        className="mx-auto flex min-h-screen w-full max-w-5xl flex-col px-5 pt-4 sm:px-7 sm:pt-6"
        style={{ paddingBottom: (activeLookup !== null || addPhraseModalOpen) ? `calc(${splitBottomPct}vh + 4rem)` : '6rem' }}
      >
        <ReaderHeader
          hidden={headerHidden}
          onMenuOpen={() => openPanel("menu")}
          paragraphCount={annotations.length}
          selectedCount={selectedFragments.length}
          readerLabel={readerLabel}
        />

        {devMode && (
          <div className="mb-1 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-2xl border border-dashed border-slate-300 bg-slate-50/80 px-4 py-2 text-xs text-slate-600">
            <span className="font-semibold uppercase tracking-[0.18em] text-slate-500">
              dev · pinyin source
            </span>
            <span className="flex items-center gap-1">
              <span className="text-slate-400">model:</span>
              {(["g2pm", "g2pw", "g2pc", "llm"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => switchAbModel(m)}
                  className={`rounded-full px-2.5 py-0.5 font-semibold transition ${
                    abModel === m
                      ? "bg-slate-700 text-white"
                      : "border border-slate-300 bg-white text-slate-500 hover:border-slate-400"
                  }`}
                >
                  {modelLabel(m)}
                </button>
              ))}
            </span>
            <span className="underline decoration-emerald-500 decoration-2 underline-offset-4">
              {modelLabel(abModel)} override
            </span>
            <span className="underline decoration-amber-500 decoration-2 underline-offset-4">
              conflict · dictionary kept
              {conflictCount > 0 && (
                <span className="ml-1 rounded-full bg-amber-100 px-1.5 py-px font-semibold text-amber-700">
                  {conflictCount}
                </span>
              )}
            </span>
            <span className="text-slate-400">no underline = dictionary</span>
            {provenanceRunning && !provenanceProvisioning && (
              <span className="flex items-center gap-1 font-semibold text-slate-500">
                <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-slate-300 border-t-slate-600" />
                running {modelLabel(abModel)}…
              </span>
            )}
            {provenanceProvisioning && (
              <span className="flex items-center gap-1 font-semibold text-sky-600">
                <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-sky-200 border-t-sky-600" />
                provisioning g2pW model (~590MB)…
              </span>
            )}
            {provenanceFailed && (
              <span className="font-semibold text-rose-500">
                · {modelLabel(abModel)} provenance unavailable
              </span>
            )}
          </div>
        )}

        {errorMessage && (
          <div
            className="mt-4 rounded-3xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
          >
            {errorMessage}
          </div>
        )}

        <main className="flex-1 pt-4 sm:pt-6">
          {annotating ? (
            <section className="rounded-[2rem] border border-slate-200 bg-white px-6 py-16 text-center shadow-sm">
              <p className="text-sm font-semibold uppercase tracking-[0.25em] text-sky-700">
                Annotating
              </p>
              <p className="mt-3 text-lg text-slate-600">
                Processing text, this may take a moment…
              </p>
            </section>
          ) : annotations.length === 0 ? (
            <section className="rounded-[2rem] border border-dashed border-slate-300 bg-white px-6 py-14 text-center shadow-sm">
              <p className="text-sm font-semibold uppercase tracking-[0.25em] text-slate-500">
                Reader ready
              </p>
              <h2 className="mt-3 text-2xl font-semibold text-slate-950">
                Open a chapter from the library to start reading.
              </h2>
              <p className="mx-auto mt-3 max-w-xl text-sm leading-6 text-slate-600">
                The reading surface stays clear until you need support tools. Use the
                action buttons on the right edge to open the library, manage memory,
                or switch modes.
              </p>
              <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-center">
                <button
                  type="button"
                  onClick={() => openPanel("library")}
                 data-reader-interactive="true"
                 className="rounded-full bg-slate-900 px-5 py-3 text-sm font-semibold text-white transition hover:bg-slate-700"
                >
                 Browse library
                </button>
                <button
                 type="button"
                 onClick={() => openPanel("menu")}
                 data-reader-interactive="true"
                 className="rounded-full border border-slate-200 px-5 py-3 text-sm font-semibold text-slate-700 transition hover:border-slate-300 hover:bg-slate-50"
                >
                 Open menu
                </button>
              </div>
            </section>
          ) : (
            <article
              className="reader-text space-y-5"
              onClick={(event) => toggleActionRailFromSurface(event.target)}
            >
              <ChapterNavigation {...chapterNavigationProps} />
              {annotations.map((paragraph, paragraphIndex) => (
                <div
                  key={`paragraph-${paragraphIndex}`}
                  className="py-1"
                >
                  {paragraph.length === 0 ? (
                    <div className="h-6" />
                  ) : (
                    <div className="flex flex-wrap items-end gap-x-0 gap-y-2 leading-[3.4rem]">
                      {paragraph.map((item, index) =>
                        renderAnnotationItem(item, index, paragraphIndex),
                      )}
                    </div>
                  )}
                </div>
              ))}
              <ChapterNavigation
                {...chapterNavigationProps}
                chapterLabel={selectedChapter || "this chapter"}
              />
            </article>
          )}
        </main>
      </div>

      {actionRailVisible ? (
        <SideActionRail
          onOpenLibrary={() => openPanel("library")}
          onOpenMemory={() => openPanel("review")}
          onSaveMemory={() => void handleMemorySave()}
          onUndoMemory={undoSelection}
          onRedoMemory={redoSelection}
          onOpenMenu={() => openPanel("menu")}
          canSaveMemory={selectedFragments.length > 0}
          savingMemory={savingMemory}
          canUndoMemory={selectionHistory.length > 0}
          canRedoMemory={selectionFuture.length > 0}
          bottomOffset={(activeLookup !== null || addPhraseModalOpen) ? splitBottomPct : 0}
        />
      ) : null}

      {activePanel === "library" ? (
        <Overlay
          label="Novel library"
          onClose={() => setActivePanel(null)}
          variant="popup"
        >
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-950">Chapter library</h2>
              <p className="text-sm text-slate-600">
                Choose a book, then a chapter, and jump straight back into the reader.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActivePanel(null)}
              className="rounded-full border border-slate-200 px-3 py-1 text-sm font-semibold text-slate-700"
            >
              Close
            </button>
          </div>
          <div className="space-y-4 overflow-y-auto px-5 py-5">
            <label className="block space-y-2 text-sm text-slate-700">
              <span className="font-medium">Book</span>
              <select
                value={selectedNovel}
                onChange={(event) => {
                  setSelectedNovel(event.target.value);
                  setSelectedChapter("");
                }}
                disabled={loadingNovels}
                className="w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none transition focus:border-sky-400 focus:bg-white"
              >
                <option value="">Select a book</option>
                {Object.entries(novels).map(([novelName, chapters]) => (
                  <option key={novelName} value={novelName}>
                    {novelName} [{chapters.length}]
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-2 text-sm text-slate-700">
              <span className="font-medium">Chapter</span>
              <select
                value={selectedChapter}
                onChange={(event) => setSelectedChapter(event.target.value)}
                disabled={!selectedNovel || loadingNovels}
                className="w-full rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none transition focus:border-sky-400 focus:bg-white"
              >
                <option value="">Select a chapter</option>
                {(novels[selectedNovel] ?? []).map((chapter) => (
                  <option key={chapter} value={chapter}>
                    {chapter}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={() => void handleChapterLoad()}
              disabled={loadingChapter || annotating || !selectedNovel || !selectedChapter}
              className="w-full rounded-full bg-slate-900 px-5 py-3 text-sm font-semibold text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:bg-slate-300 sm:w-auto"
            >
              {loadingChapter ? "Loading chapter…" : "Load and annotate"}
            </button>
          </div>
        </Overlay>
      ) : null}

      {activePanel === "review" ? (
        <Overlay label="Memory" onClose={() => setActivePanel(null)} variant="popup">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-950">Memory</h2>
              <p className="text-sm text-slate-600">
                Inspect recognized characters and sync them with the memory endpoints.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActivePanel(null)}
              className="rounded-full border border-slate-200 px-3 py-1 text-sm font-semibold text-slate-700"
            >
              Close
            </button>
          </div>
          <div className="space-y-5 overflow-y-auto px-5 py-5">
            <div className="flex flex-wrap items-center gap-3">
              <div className="rounded-full bg-slate-100 px-4 py-2 text-sm font-medium text-slate-700">
                Current code: {memoryCode}
              </div>
              <div className="rounded-full bg-slate-100 px-4 py-2 text-sm font-medium text-slate-700">
                Fragments: {selectedFragments.length}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] lg:grid-cols-[minmax(0,1fr)_auto_auto]">
              <input
                type="number"
                min="0"
                value={memoryCodeInput}
                onChange={(event) => setMemoryCodeInput(event.target.value)}
                className="min-w-0 rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 outline-none transition focus:border-sky-400 focus:bg-white sm:col-span-2 lg:col-span-1"
                placeholder="Memory code"
              />
              <button
                type="button"
                onClick={() => void handleMemoryLoad()}
                disabled={loadingMemory}
                className="w-full rounded-full border border-slate-200 px-5 py-3 text-sm font-semibold text-slate-700 transition hover:border-slate-300 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
              >
                {loadingMemory ? "Loading…" : "Load memory"}
              </button>
              <button
                type="button"
                onClick={() => void handleMemorySave()}
                disabled={savingMemory || selectedFragments.length === 0}
                className="w-full rounded-full bg-emerald-600 px-5 py-3 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300 sm:w-auto"
              >
                {savingMemory ? "Saving…" : "Save memory"}
              </button>
            </div>

            {selectedFragments.length === 0 ? (
              <div className="rounded-3xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">
                Reader mode taps collect recognized characters here.
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {selectedFragments.map((fragment, index) => (
                  <button
                    key={`${fragmentKey(fragment)}-${index}`}
                    type="button"
                    onClick={() => toggleFragments([fragment])}
                    className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800"
                  >
                    {fragment.cchar} · {fragment.pinyin}
                  </button>
                ))}
              </div>
            )}
          </div>
        </Overlay>
      ) : null}

      {activePanel === "menu" ? (
        <Overlay label="Reader menu" onClose={() => setActivePanel(null)} variant="popup">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-950">Reader menu</h2>
              <p className="text-sm text-slate-600">
                Keep secondary tools nearby without moving them into the main view.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActivePanel(null)}
              className="rounded-full border border-slate-200 px-3 py-1 text-sm font-semibold text-slate-700"
            >
              Close
            </button>
          </div>
          <div className="space-y-3 overflow-y-auto px-5 py-5">
            <Link
              href="/dictionary"
              className="flex items-center justify-between rounded-3xl border border-slate-200 px-4 py-4 text-sm font-semibold text-slate-800 transition hover:border-sky-300 hover:bg-sky-50 hover:text-sky-700"
            >
              Dictionary lookup
              <span className="text-slate-400">→</span>
            </Link>
            <Link
              href="/edit-entry"
              className="flex items-center justify-between rounded-3xl border border-slate-200 px-4 py-4 text-sm font-semibold text-slate-800 transition hover:border-sky-300 hover:bg-sky-50 hover:text-sky-700"
            >
              Edit dictionary entries
              <span className="text-slate-400">→</span>
            </Link>
            <Link
              href="/manual-text"
              className="flex items-center justify-between rounded-3xl border border-slate-200 px-4 py-4 text-sm font-semibold text-slate-800 transition hover:border-sky-300 hover:bg-sky-50 hover:text-sky-700"
            >
              Manual text reader
              <span className="text-slate-400">→</span>
            </Link>
          </div>
        </Overlay>
      ) : null}

      {(activeLookup !== null || addPhraseModalOpen) ? (
        <div
          role="region"
          aria-label={addPhraseModalOpen ? "Add custom phrase" : "Dictionary lookup"}
          className="fixed inset-x-0 bottom-0 z-50 flex flex-col border-t border-slate-200 bg-white shadow-[0_-4px_24px_rgba(0,0,0,0.08)]"
          style={{ height: `${splitBottomPct}vh` }}
        >
          {/* Drag handle — long-press then drag to resize */}
          <div
            role="separator"
            aria-label="Drag to resize panel"
            className={`flex h-3 w-full shrink-0 cursor-ns-resize touch-none select-none items-center justify-center transition-colors ${
              isDividerDragging ? 'bg-sky-50' : 'bg-transparent hover:bg-slate-50'
            }`}
            onPointerDown={handleDividerPointerDown}
            onPointerMove={handleDividerPointerMove}
            onPointerUp={handleDividerPointerUp}
            onPointerCancel={handleDividerPointerUp}
          >
            <div
              className={`h-0.5 w-10 rounded-full transition-colors ${
                isDividerDragging ? 'bg-sky-400' : 'bg-slate-300'
              }`}
            />
          </div>

          {addPhraseModalOpen ? (
            <>
              {/* Add phrase panel header */}
              <div className="flex shrink-0 items-center gap-3 border-b border-slate-200 px-4 py-2.5">
                <h2 className="min-w-0 flex-1 text-base font-semibold text-slate-950">Add custom phrase</h2>
                <button
                  type="button"
                  onClick={() => { setAddPhraseModalOpen(false); clearDragSelect(); }}
                  className="rounded-full border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-600 transition hover:border-slate-300 hover:bg-slate-50"
                >
                  Cancel
                </button>
              </div>
              {/* Add phrase form body */}
              <div className="flex-1 overflow-y-auto">
                <AddPhraseModal
                  fragments={dragSelectFragments}
                  pinyin={addPhrasePinyin}
                  definition={addPhraseDefinition}
                  notes={addPhraseNotes}
                  submitting={addPhraseSubmitting}
                  onPinyinChange={setAddPhrasePinyin}
                  onDefinitionChange={setAddPhraseDefinition}
                  onNotesChange={setAddPhraseNotes}
                  onSubmit={() => {
                    const phraseText = dragSelectFragments.map((f) => f.cchar).join('');
                    void handleAddPhraseSubmit(phraseText, addPhrasePinyin, addPhraseDefinition, addPhraseNotes);
                  }}
                  onCancel={() => { setAddPhraseModalOpen(false); clearDragSelect(); }}
                />
              </div>
            </>
          ) : activeLookup !== null ? (
            <>
              {/* Panel header */}
              <div className="flex shrink-0 items-center gap-3 border-b border-slate-200 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold text-slate-950">
                      {activeLookup.fragment.cchar}
                    </h2>
                    <span className="text-sm text-slate-500">
                      {formatPinyin(activeLookup.fragment.pinyin)}
                    </span>
                  </div>
                </div>
                {/* Tap mode toggle */}
                <button
                  type="button"
                  onClick={() => setSplitTapMode((m) => m === 'lookup' ? 'memory' : 'lookup')}
                  className={`rounded-full border px-3 py-1 text-xs font-semibold transition ${
                    splitTapMode === 'lookup'
                      ? 'border-sky-300 bg-sky-50 text-sky-700'
                      : 'border-emerald-300 bg-emerald-50 text-emerald-700'
                  }`}
                >
                  {splitTapMode === 'lookup' ? 'Tap: lookup' : 'Tap: memory'}
                </button>
                <button
                  type="button"
                  onClick={resetLookupState}
                  className="rounded-full border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-600 transition hover:border-slate-300 hover:bg-slate-50"
                >
                  Hide
                </button>
              </div>

              {/* Dev-only g2pM curation: accept the suggestion or mark it wrong */}
              {isDevMode() &&
              activeLookup.fragment.source === "conflict" &&
              activeLookup.fragment.suggested_pinyin ? (
                <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-4 py-3">
                  <p className="text-sm text-amber-900">
                    {modelLabel(abModel)} suggests{" "}
                    <span className="font-semibold">
                      {formatPinyin(activeLookup.fragment.suggested_pinyin)}
                    </span>{" "}
                    instead of {formatPinyin(activeLookup.fragment.pinyin)}
                  </p>
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const training = getTrainingContext();
                        void curatePriority(
                          activeLookup.phrase?.text ??
                            activeLookup.fragment.cchar,
                          activeLookup.phraseIndex ?? 0,
                          activeLookup.fragment.suggested_pinyin ?? "",
                          training?.context ?? null,
                          training?.contextIndex ?? null,
                        );
                      }}
                      className="rounded-full bg-emerald-600 px-4 py-1.5 text-sm font-semibold text-white transition active:bg-emerald-700"
                    >
                      ✓ Use this reading
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        // Dismissals are scoped to the character's immediate
                        // neighbors within the phrase, so the same suggestion
                        // can still flag in other words.
                        const phraseText =
                          activeLookup.phrase?.text ??
                          activeLookup.fragment.cchar;
                        const pIdx = activeLookup.phraseIndex ?? 0;
                        const training = getTrainingContext();
                        void dismissSuggestion(
                          activeLookup.fragment.cchar,
                          activeLookup.fragment.pinyin,
                          activeLookup.fragment.suggested_pinyin ?? "",
                          pIdx > 0 ? phraseText[pIdx - 1] : "",
                          pIdx < phraseText.length - 1
                            ? phraseText[pIdx + 1]
                            : "",
                          training?.context ?? null,
                          training?.contextIndex ?? null,
                        );
                      }}
                      className="rounded-full bg-red-600 px-4 py-1.5 text-sm font-semibold text-white transition active:bg-red-700"
                    >
                      ✗ Mark as wrong
                    </button>
                  </div>
                </div>
              ) : null}

              {/* Scrollable definitions */}
              <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
                {lookupError ? (
                  <div className="rounded-3xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
                    {lookupError}
                  </div>
                ) : null}

                {/* Parent phrase section: shown only when a parent phrase exists */}
                {activeLookup.phrase ? (
                  <section className="space-y-3">
                    <div>
                      <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
                        Parent phrase
                      </h3>
                      <div className="mt-1 flex flex-wrap items-center gap-2">
                        <span className="text-lg font-semibold text-slate-950">
                          {activeLookup.phrase.text}
                        </span>
                        {activeLookup.phrase.pinyin ? (
                          <span className="rounded-full bg-sky-100 px-3 py-1 text-sm font-medium text-sky-800">
                            {formatPinyin(activeLookup.phrase.pinyin)}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {activeLookup.phrase.english ? (
                      <p className="rounded-3xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm leading-6 text-slate-600">
                        Annotation gloss: {activeLookup.phrase.english}
                      </p>
                    ) : null}

                    {loadingLookup ? (
                      <div className="rounded-3xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-sm text-slate-500">
                        Loading phrase matches…
                      </div>
                    ) : phraseLookupEntries.length > 0 ? (
                      <div className="space-y-3">
                        {phraseLookupEntries.map((entry, index) => (
                          <LookupEntryCard
                            key={`${activeLookup.phrase?.key ?? 'phrase'}-${index}`}
                            entry={entry}
                          />
                        ))}
                      </div>
                    ) : null}
                  </section>
                ) : null}

                <section className="space-y-3">
                  <div>
                    <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
                      Character entries
                    </h3>
                    <p className="text-sm text-slate-600">
                      {fragmentLookupEntries.length > 1
                        ? 'Multiple pronunciations found for this character.'
                        : 'Saved dictionary entries for the tapped character.'}
                    </p>
                  </div>

                  {loadingLookup ? (
                    <div className="rounded-3xl border border-dashed border-slate-300 bg-slate-50 px-4 py-10 text-center text-sm text-slate-500">
                      Loading dictionary matches…
                    </div>
                  ) : fragmentLookupEntries.length === 0 ? (
                    <div className="rounded-3xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-sm text-slate-500">
                      No saved dictionary entry was returned for this character yet.
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {fragmentLookupEntries.map((entry, index) => {
                        const toggleTarget = activeLookup.fragment;
                        return (
                          <LookupEntryCard
                            key={`${entry.simplified}::${entry.pinyin}-${index}`}
                            entry={entry}
                            memoryToggle={{
                              isInMemory: selectedKeys.has(fragmentKey(toggleTarget)),
                              onToggle: () => toggleFragments([toggleTarget]),
                            }}
                          />
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>
            </>
          ) : null}
        </div>
      ) : null}

    </div>
  );
}
