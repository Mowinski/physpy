"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { captureReportReferral, trackEvent } from "./analytics";

export type Locale = "pl" | "en";

const STORAGE_KEY = "physpy_lang";

export interface Translations {
  nav: {
    features: string;
    comparison: string;
    download: string;
    pricing: string;
    cta: string;
  };
  hero: {
    badge: string;
    titleLine1: string;
    titleHighlight: string;
    subtitle: string;
    downloadFor: string;
    otherPlatforms: string;
    pricingBtn: string;
    comingSoonNote: string;
    videoLabel: string;
    videoPlaying: string;
    videoPaused: string;
    replay: string;
    stats: Array<{ value: string; label: string }>;
  };
  comparison: {
    eyebrow: string;
    title: string;
    subtitle: string;
    beforeLabel: string;
    afterLabel: string;
    tabs: Array<{
      id: string;
      label: string;
      caption: string;
      asciiLines: string[];
    }>;
  };
  features: {
    eyebrow: string;
    title: string;
    subtitle: string;
    items: Array<{
      id: string;
      tag: string;
      title: string;
      description: string;
      bullets: string[];
      visualType:
        | "ide"
        | "units"
        | "symbolic"
        | "cells"
        | "descriptions"
        | "plots"
        | "export"
        | "report";
    }>;
  };
  downloadSection: {
    eyebrow: string;
    title: string;
    subtitle: string;
    detectedBadge: string;
    buttonPrefix: string;
    comingSoonToast: string;
    zeroConfigNote: string;
  };
  pricing: {
    eyebrow: string;
    title: string;
    subtitle: string;
    monthly: string;
    yearly: string;
    saveBadge: string;
    perMonth: string;
    perYear: string;
    customPrice: string;
    draftNotice: string;
    mostPopular: string;
    tiers: Array<{
      id: "free" | "student" | "university" | "business";
      name: string;
      tagline: string;
      monthlyPrice: string;
      yearlyPrice: string;
      periodLabel: string;
      cta: string;
      ctaHref: string;
      highlighted?: boolean;
      badge?: string;
      features: string[];
    }>;
    tableTitle: string;
    tableRows: Array<{
      feature: string;
      free: string;
      student: string;
      university: string;
      business: string;
    }>;
    faqTitle: string;
    faqs: Array<{ q: string; a: string }>;
  };
  footer: {
    tagline: string;
    product: string;
    resources: string;
    legal: string;
    links: {
      features: string;
      comparison: string;
      pricing: string;
      download: string;
      reportsInfo: string;
    };
    copyright: string;
  };
}

export const TRANSLATIONS: Record<Locale, Translations> = {
  pl: {
    nav: {
      features: "Funkcje",
      comparison: "Przed i Po",
      download: "Pobierz",
      pricing: "Cennik",
      cta: "Pobierz PhysPy",
    },
    hero: {
      badge: "Python + Mathcad + LaTeX w jednym IDE",
      titleLine1: "Notatnik inżynierski, który liczy",
      titleHighlight: "jednostki, niepewności i LaTeX na żywo.",
      subtitle:
        "Piszesz czytelny kod w czystym ASCII (\\rho_0, 1000 [kg/m^3], Pomiar(...)). Edytor renderuje go natychmiast jako wzory KaTeX, a transpilator zamienia w czysty Python z biblioteką pint.",
      downloadFor: "Pobierz dla",
      otherPlatforms: "Wszystkie platformy (macOS, Windows, Linux)",
      pricingBtn: "Zobacz cennik",
      comingSoonNote:
        "Instalatory wersji v1.1 zostaną podpięte wkrótce — wybrana platforma została zapamiętana.",
      videoLabel: "Podgląd pracy w PhysPy (symulacja wideo)",
      videoPlaying: "Odtwarzanie",
      videoPaused: "Pauza",
      replay: "Od początku",
      stats: [
        { value: "Live KaTeX", label: "Renderowanie wzorów w edytorze" },
        { value: "pint + Pomiar", label: "Jednostki SI i propagacja błędów" },
        { value: "Izolowane komórki", label: "Jawny export między sekcjami" },
      ],
    },
    comparison: {
      eyebrow: "Przed i Po",
      title: "Czysty tekst w pliku. Matematyka na ekranie.",
      subtitle:
        "Pliki .ppy pozostają zwykłym tekstem, który bez problemu przejrzysz w Git diff. W edytorze PhysPy zamienia je na czytelny zapis inżynierski.",
      beforeLabel: "Plik źródłowy .ppy (ASCII)",
      afterLabel: "Widok w PhysPy (KaTeX + pint + Pomiar)",
      tabs: [
        {
          id: "units",
          label: "Jednostki",
          caption: "Automatyczna analiza wymiarowa i konwersja -> [kPa]",
          asciiLines: [
            "export const \\rho_0 = 1000.0 [kg/m^3]",
            "export const g = \\const{g}",
            "h = 12.5 [m]",
            "p = (\\rho_0 * g * h) -> [kPa]",
            "print(f'p = {p:.2f}')",
          ],
        },
        {
          id: "uncertainty",
          label: "Niepewności (Pomiar)",
          caption: "Propagacja niepewności Gaussa i błąd względny .rel",
          asciiLines: [
            "import numpy as np",
            "d = Pomiar(9.885 [mm], 0.033 [mm])",
            "l = Pomiar(120.4 [mm], 0.2 [mm])",
            "V = (np.pi * (d / 2) * (d / 2) * l) -> [cm^3]",
            "print(f'V = {V} (err {V.rel:.2f}%)')",
          ],
        },
        {
          id: "matrix",
          label: "Macierze i mechanika",
          caption: "Natywna składnia macierzy z separatorem ';' i renderowaniem 2D",
          asciiLines: [
            "\\sigma_x = [0, 1; 1, 0]",
            "\\sigma_z = [1, 0; 0, -1]",
            "comm = \\sigma_x @ \\sigma_z - \\sigma_z @ \\sigma_x",
            "comm",
          ],
        },
      ],
    },
    features: {
      eyebrow: "Najważniejsze funkcje",
      title: "Zbudowane dla fizyków, inżynierów i laboratoriów",
      subtitle:
        "Koniec z przełączaniem między Excelem, Mathcadem, Jupyterem i edytorem LaTeX. Wszystko działa spójnie w lekkiej aplikacji desktopowej.",
      items: [
        {
          id: "ide",
          tag: "Edytor & KaTeX",
          title: "Pełne środowisko desktopowe z podglądem na żywo",
          description:
            "Natywna aplikacja (Tauri 2 + Rust) uruchamia się w ułamku sekundy. CodeMirror 6 zamienia greckie symbole, ułamki, pierwiastki i macierze w czytelne wzory bez opuszczania klawiatury.",
          bullets: [
            "Autouzupełnianie symboli fizycznych po wpisaniu '\\'",
            "Wbudowane stałe CODATA/SI (\\const{g}, \\const{c}, \\const{k_B})",
            "Podgląd transpilowanego Pythona jednym skrótem (⌘P)",
          ],
          visualType: "ide",
        },
        {
          id: "units",
          tag: "Jednostki & Pomiar",
          title: "Kontrola wymiarów i niepewności pomiarowe bez wysiłku",
          description:
            "Zapomnij o błędach typu dodanie metrów do sekund. Typ pint sprawdza wymiary przy każdym obliczeniu, a klasa Pomiar automatycznie propaguje niepewności laboratoryjne.",
          bullets: [
            "Szybka konwersja składnią -> [kPa] lub -> [mm]",
            "Niezmienne stałe const z natychmiastowym ostrzeżeniem przy nadpisaniu",
            "Struktury struct z automatycznymi jednostkami pól",
          ],
          visualType: "units",
        },
        {
          id: "symbolic",
          tag: "Obliczenia symboliczne",
          title: "Algebra symboliczna SymPy z wynikiem w LaTeX",
          description:
            "Pochodne, całki, równania różniczkowe i upraszczanie wyrażeń działają natywnie w notatniku. Wyniki symboliczne renderują się czytelnie jako wzory matematyczne bezpośrednio pod komórką.",
          bullets: [
            "Pełna integracja z SymPy (diff, integrate, solve, simplify)",
            "Automatyczne renderowanie wyrażeń symbolicznych w KaTeX",
            "Łączenie obliczeń symbolicznych z jednostkami i wykresami numerycznymi",
          ],
          visualType: "symbolic",
        },
        {
          id: "cells",
          tag: "Izolacja & Debug",
          title: "Izolowane komórki z jawnym export i Step Debuggerem",
          description:
            "Każda komórka ma izolowany zasięg zmiennych — pomocnicze obliczenia nie zaśmiecają reszty notatnika. Udostępniasz tylko to, co oznaczysz słowem export.",
          bullets: [
            "Variables Drawer ze stanem zmiennych na żywo",
            "Step Debugger (F10 / F11) z podglądem zmiennych lokalnych",
            "Wizualny kreator macierzy (⇧⌘M) oraz formatter przy zapisie",
          ],
          visualType: "cells",
        },
        {
          id: "descriptions",
          tag: "Opisy obiektów",
          title: "Dodawaj opisy do każdej zmiennej, stałej i obiektu",
          description:
            "Kliknij dowolną zmienną lub stałą w panelu Variables i dopisz jej opis fizyczny, jednostkę czy źródło. Opisy synchronizują się z komentarzami w kodzie i trafiają do dokumentacji.",
          bullets: [
            "Szybkie dodawanie opisów bezpośrednio w tabeli Variables",
            "Dwukierunkowa synchronizacja z komentarzami w pliku .ppy",
            "Czytelne zestawienie parametrów dla współpracowników i promotorów",
          ],
          visualType: "descriptions",
        },
        {
          id: "export",
          tag: "Wykresy & LaTeX",
          title: "Wykresy inline, Pinned Plots Gallery i edytor LaTeX",
          description:
            "Przypinaj wykresy matplotlib w galerii i porównuj je obok siebie w trybie Compare. Obok obliczeń masz wbudowany edytor LaTeX z SyncTeX i podglądem PDF.",
          bullets: [
            "Pinned Plots Gallery z trybem porównania (Compare Mode)",
            "Zintegrowany edytor LaTeX z SyncTeX i podglądem PDF",
            "Automatyczne formatowanie macierzy, tabel i równań",
          ],
          visualType: "export",
        },
        {
          id: "report",
          tag: "Raporty HTML w chmurze",
          title: "Eksportuj i udostępniaj gotowy raport pod linkiem /r/<id>",
          description:
            "Jednym kliknięciem wyeksportujesz notatnik do samodzielnego pliku HTML lub opublikujesz go na serwerze PhysPy Cloud — odbiorca otwiera czysty raport w przeglądarce bez instalowania Pythona.",
          bullets: [
            "Zwijane bloki kodu, wzory KaTeX i wykresy w jednym widoku",
            "Publiczny lub prywatny link /r/<id> gotowy do wysłania",
            "Przełącznik jasnego/ciemnego motywu oraz eksport do druku / PDF",
          ],
          visualType: "report",
        },
      ],
    },
    downloadSection: {
      eyebrow: "Rozpocznij za darmo",
      title: "Pobierz PhysPy na swój system",
      subtitle:
        "Zero konfiguracji Pythona na start — aplikacja automatycznie zarządza środowiskiem wirtualnym i pakietami naukowymi.",
      detectedBadge: "Wykryty system",
      buttonPrefix: "Pobierz dla",
      comingSoonToast:
        "Linki instalatorów zostaną podpięte po finalnym wydaniu (AP-6). Wybrana platforma:",
      zeroConfigNote:
        "macOS (.dmg), Windows (.msi) oraz Linux (.AppImage / .deb). Linki pobierania wkrótce.",
    },
    pricing: {
      eyebrow: "Cennik (wersja robocza)",
      title: "Proste plany dla studentów, uczelni i zespołów R&D",
      subtitle:
        "Lokalny notatnik i transpilator fizyczny pozostają darmowe. Płatne plany odblokowują chmurę PhysPy Cloud, asystenta AI oraz licencjonowanie grupowe.",
      monthly: "Miesięcznie",
      yearly: "Rocznie",
      saveBadge: "Oszczędzasz 20%",
      perMonth: "/ mies.",
      perYear: "/ rok",
      customPrice: "Wycena indywidualna",
      draftNotice:
        "Uwaga: poniższe kwoty mają charakter roboczy i mogą ulec zmianie przed premierą komercyjną.",
      mostPopular: "Dla studentów",
      tiers: [
        {
          id: "free",
          name: "Free",
          tagline: "Do nauki, projektów domowych i szybkich obliczeń lokalnych.",
          monthlyPrice: "0 zł",
          yearlyPrice: "0 zł",
          periodLabel: "na zawsze",
          cta: "Zacznij za darmo",
          ctaHref: "/#download",
          features: [
            "Pełny edytor desktopowy (macOS, Windows, Linux)",
            "Transpilator PhysPy + jednostki pint + Pomiar",
            "Eksport raportów do lokalnego pliku HTML",
            "Do 3 opublikowanych raportów w chmurze (/r/...)",
            "Podstawowe limity asystenta AI",
          ],
        },
        {
          id: "student",
          name: "Student",
          tagline: "Pełna moc IDE na laboratoria, sprawozdania i pracę dyplomową.",
          monthlyPrice: "19 zł",
          yearlyPrice: "180 zł",
          periodLabel: "z ważną legitymacją / .edu",
          cta: "Wybierz plan Student",
          ctaHref: "/#download",
          highlighted: true,
          badge: "Najlepszy na studia",
          features: [
            "Wszystko z planu Free",
            "Nielimitowana publikacja raportów HTML w chmurze",
            "Rozszerzony limit PhysPy Cloud AI + korekta stylu LaTeX",
            "Push-to-Talk Voice Prompt Refiner",
            "Synchronizacja szablonów sprawozdań",
          ],
        },
        {
          id: "university",
          name: "Uczelnia",
          tagline: "Licencje wydziałowe i pracownie komputerowe bez barier.",
          monthlyPrice: "Wycena indywidualna",
          yearlyPrice: "Wycena indywidualna",
          periodLabel: "licencja kampusowa / roczna",
          cta: "Zapytaj o ofertę dla uczelni",
          ctaHref: "mailto:kontakt@physpy.dev?subject=Oferta%20dla%20uczelni",
          features: [
            "Pakiety stanowisk dla laboratoriów i całych wydziałów",
            "Centralne zarządzanie licencjami przez panel admina",
            "Dedykowane limity AI dla studentów i prowadzących",
            "Gotowe szablony ćwiczeń laboratoryjnych (.ppy)",
            "Wsparcie wdrożeniowe i faktura VAT / PZP",
          ],
        },
        {
          id: "business",
          name: "Firma",
          tagline: "Dla działów R&D, biur projektowych i zespołów inżynierskich.",
          monthlyPrice: "79 zł",
          yearlyPrice: "750 zł",
          periodLabel: "za stanowisko",
          cta: "Skontaktuj się w sprawie licencji",
          ctaHref: "mailto:kontakt@physpy.dev?subject=Oferta%20dla%20firmy",
          features: [
            "Licencja komercyjna do zastosowań przemysłowych",
            "Najwyższe limity AI oraz priorytetowe modele",
            "Prywatne raporty firmowe i kontrola dostępu",
            "Wsparcie priorytetowe oraz SLA",
            "Możliwość dedykowanego wdrożenia chmurowego",
          ],
        },
      ],
      tableTitle: "Porównanie planów",
      tableRows: [
        {
          feature: "Notatnik desktopowy + KaTeX + pint + Pomiar",
          free: "Tak",
          student: "Tak",
          university: "Tak",
          business: "Tak",
        },
        {
          feature: "Lokalny eksport HTML i LaTeX / PDF",
          free: "Tak",
          student: "Tak",
          university: "Tak",
          business: "Tak",
        },
        {
          feature: "Publikacja raportów w chmurze (/r/<id>)",
          free: "Do 3",
          student: "Bez limitu",
          university: "Bez limitu",
          business: "Bez limitu + prywatne",
        },
        {
          feature: "Asystent AI + Korekta LaTeX + Voice PTT",
          free: "Limit podstawowy",
          student: "Rozszerzony",
          university: "Pula wydziałowa",
          business: "Priorytetowy",
        },
        {
          feature: "Zarządzanie zespołem / stanowiskami",
          free: "—",
          student: "—",
          university: "Panel wydziałowy",
          business: "Panel firmowy + SLA",
        },
      ],
      faqTitle: "Częste pytania",
      faqs: [
        {
          q: "Czy muszę płacić, żeby używać jednostek pint i renderowania KaTeX?",
          a: "Nie. Rdzeń PhysPy — edytor, transpilator Pythona, jednostki fizyczne, Pomiar, debugger oraz lokalny eksport HTML — jest dostępny w darmowym planie Free.",
        },
        {
          q: "Jak działa zniżka dla studentów?",
          a: "Plan Student wymaga potwierdzenia statusu studenta (np. adresem w domenie uczelnianej). Zapewnia pełny dostęp do funkcji chmurowych i wyższych limitów AI w niższej cenie.",
        },
        {
          q: "Jak rozliczana jest oferta dla uczelni?",
          a: "Uczelnie i wydziały mogą zamówić pakiet stanowisk na pracownie lub licencję roczną dla studentów i kadry z centralnym panelem zarządzania i fakturą VAT.",
        },
      ],
    },
    footer: {
      tagline:
        "Desktopowy notatnik Python + matematyka/fizyka z jednostkami, niepewnościami i raportami HTML.",
      product: "Produkt",
      resources: "Zasoby",
      legal: "Informacje",
      links: {
        features: "Funkcje",
        comparison: "Przed i Po",
        pricing: "Cennik",
        download: "Pobierz",
        reportsInfo: "Raporty /r/<id>",
      },
      copyright: "© 2026 PhysPy (Vulpesoft). Wszystkie prawa zastrzeżone.",
    },
  },
  en: {
    nav: {
      features: "Features",
      comparison: "Before & After",
      download: "Download",
      pricing: "Pricing",
      cta: "Download PhysPy",
    },
    hero: {
      badge: "Python + Mathcad + LaTeX in one IDE",
      titleLine1: "The engineering notebook that computes",
      titleHighlight: "units, uncertainties & live LaTeX.",
      subtitle:
        "Write clean plain-ASCII code (\\rho_0, 1000 [kg/m^3], Pomiar(...)). The editor renders it live as KaTeX math while the transpiler turns it into standard Python with pint.",
      downloadFor: "Download for",
      otherPlatforms: "All platforms (macOS, Windows, Linux)",
      pricingBtn: "View Pricing",
      comingSoonNote:
        "v1.1 installers will be linked shortly — your selected platform has been noted.",
      videoLabel: "PhysPy Workflow Demo (simulated video)",
      videoPlaying: "Playing",
      videoPaused: "Paused",
      replay: "Replay",
      stats: [
        { value: "Live KaTeX", label: "Real-time math rendering in editor" },
        { value: "pint + Pomiar", label: "SI units & Gaussian error propagation" },
        { value: "Isolated cells", label: "Explicit export across sections" },
      ],
    },
    comparison: {
      eyebrow: "Before & After",
      title: "Plain text on disk. Mathematical clarity on screen.",
      subtitle:
        ".ppy files remain clean, Git-diffable text. Inside PhysPy, they come alive with mathematical notation, unit checks, and uncertainty propagation.",
      beforeLabel: "Source file .ppy (ASCII)",
      afterLabel: "Inside PhysPy (KaTeX + pint + Pomiar)",
      tabs: [
        {
          id: "units",
          label: "Units",
          caption: "Automatic dimensional analysis and -> [kPa] conversion",
          asciiLines: [
            "export const \\rho_0 = 1000.0 [kg/m^3]",
            "export const g = \\const{g}",
            "h = 12.5 [m]",
            "p = (\\rho_0 * g * h) -> [kPa]",
            "print(f'p = {p:.2f}')",
          ],
        },
        {
          id: "uncertainty",
          label: "Uncertainties (Pomiar)",
          caption: "Gaussian error propagation & relative error .rel",
          asciiLines: [
            "import numpy as np",
            "d = Pomiar(9.885 [mm], 0.033 [mm])",
            "l = Pomiar(120.4 [mm], 0.2 [mm])",
            "V = (np.pi * (d / 2) * (d / 2) * l) -> [cm^3]",
            "print(f'V = {V} (err {V.rel:.2f}%)')",
          ],
        },
        {
          id: "matrix",
          label: "Matrices & Physics",
          caption: "Native matrix literals with ';' row separators & 2D rendering",
          asciiLines: [
            "\\sigma_x = [0, 1; 1, 0]",
            "\\sigma_z = [1, 0; 0, -1]",
            "comm = \\sigma_x @ \\sigma_z - \\sigma_z @ \\sigma_x",
            "comm",
          ],
        },
      ],
    },
    features: {
      eyebrow: "Core Features",
      title: "Built for physicists, engineers, and research labs",
      subtitle:
        "Stop juggling Excel, Mathcad, Jupyter, and a separate LaTeX editor. Everything lives in one fast, native desktop workspace.",
      items: [
        {
          id: "ide",
          tag: "Editor & KaTeX",
          title: "Native desktop workspace with live mathematical rendering",
          description:
            "Powered by Tauri 2 + Rust, PhysPy launches in milliseconds. CodeMirror 6 renders Greek symbols, fractions, roots, and matrices inline without leaving your keyboard.",
          bullets: [
            "Instant symbol autocomplete triggered by '\\'",
            "Built-in CODATA/SI constants (\\const{g}, \\const{c}, \\const{k_B})",
            "Live transpiled Python preview with a single shortcut (⌘P)",
          ],
          visualType: "ide",
        },
        {
          id: "units",
          tag: "Units & Pomiar",
          title: "Zero-effort dimensional analysis & measurement uncertainties",
          description:
            "Never accidentally add meters to seconds again. pint validates every equation's dimensions, while Pomiar propagates measurement uncertainties automatically.",
          bullets: [
            "Clean conversion syntax: -> [kPa] or -> [mm]",
            "Immutable const declarations with instant editor diagnostics",
            "Zero-boilerplate struct definitions with unit-typed fields",
          ],
          visualType: "units",
        },
        {
          id: "symbolic",
          tag: "Symbolic Math",
          title: "Symbolic algebra with SymPy & live LaTeX output",
          description:
            "Compute derivatives, integrals, differential equations, and algebraic simplifications natively in your notebook. Symbolic results render cleanly as typeset math right below each cell.",
          bullets: [
            "Full SymPy support (diff, integrate, solve, simplify)",
            "Automatic KaTeX rendering for symbolic equations in output",
            "Seamless handoff from symbolic formulas to numeric plots and units",
          ],
          visualType: "symbolic",
        },
        {
          id: "cells",
          tag: "Isolation & Debug",
          title: "Isolated cells with explicit export and Step Debugger",
          description:
            "Each cell runs in an isolated scope so helper variables never pollute downstream calculations. Share only what you explicitly mark with export.",
          bullets: [
            "Live Variables Drawer tracking runtime & pending exports",
            "Step Debugger (F10 / F11) with local variable inspection",
            "Visual Matrix Builder (⇧⌘M) and format-on-save support",
          ],
          visualType: "cells",
        },
        {
          id: "descriptions",
          tag: "Object Descriptions",
          title: "Add descriptions to every variable, constant, and object",
          description:
            "Click any variable or constant in the Variables Drawer to attach a physical meaning, note, or reference. Descriptions stay in sync with your .ppy file comments.",
          bullets: [
            "Inline description editor right inside the Variables table",
            "Two-way sync with source code comments in .ppy",
            "Clear parameter documentation for teammates and reviewers",
          ],
          visualType: "descriptions",
        },
        {
          id: "export",
          tag: "Plots & LaTeX",
          title: "Inline plots, Pinned Plots Gallery & LaTeX editor",
          description:
            "Pin matplotlib charts to the gallery and inspect them side-by-side in Compare Mode. Author papers alongside calculations with built-in LaTeX, SyncTeX, and PDF preview.",
          bullets: [
            "Pinned Plots Gallery with side-by-side Compare Mode",
            "Integrated LaTeX editor with SyncTeX and PDF viewer",
            "Clean formatting for matrices, tables, and equations",
          ],
          visualType: "export",
        },
        {
          id: "report",
          tag: "Cloud HTML Reports",
          title: "Export & share interactive HTML reports at /r/<id>",
          description:
            "Export a standalone HTML file or publish directly to PhysPy Cloud in one click — anyone can inspect your formulas, plots, and results in a browser without installing Python.",
          bullets: [
            "Collapsible code blocks, KaTeX equations, and embedded plots",
            "Shareable /r/<id> link ready for teammates or students",
            "Built-in dark/light theme toggle and print-to-PDF support",
          ],
          visualType: "report",
        },
      ],
    },
    downloadSection: {
      eyebrow: "Get Started Free",
      title: "Download PhysPy for your OS",
      subtitle:
        "Zero-config Python setup out of the box — PhysPy manages virtual environments and scientific packages automatically.",
      detectedBadge: "Detected OS",
      buttonPrefix: "Download for",
      comingSoonToast:
        "Installer links will be attached upon final release (AP-6). Selected platform:",
      zeroConfigNote:
        "macOS (.dmg), Windows (.msi), and Linux (.AppImage / .deb). Download links coming soon.",
    },
    pricing: {
      eyebrow: "Pricing (Draft)",
      title: "Simple plans for students, universities & R&D teams",
      subtitle:
        "The local notebook and physics transpiler are free forever. Paid plans unlock PhysPy Cloud, AI assistants, and organization-wide licensing.",
      monthly: "Monthly",
      yearly: "Yearly",
      saveBadge: "Save 20%",
      perMonth: "/ mo",
      perYear: "/ yr",
      customPrice: "Custom quote",
      draftNotice:
        "Note: the prices below are draft placeholders and may be adjusted before commercial launch.",
      mostPopular: "For Students",
      tiers: [
        {
          id: "free",
          name: "Free",
          tagline: "For hobbyists, coursework, and fast local calculations.",
          monthlyPrice: "$0",
          yearlyPrice: "$0",
          periodLabel: "forever",
          cta: "Start for Free",
          ctaHref: "/#download",
          features: [
            "Full desktop IDE (macOS, Windows, Linux)",
            "PhysPy transpiler + pint units + Pomiar",
            "Standalone local HTML report export",
            "Up to 3 published cloud reports (/r/...)",
            "Standard AI assistant quota",
          ],
        },
        {
          id: "student",
          name: "Student",
          tagline: "Full IDE power for lab reports, coursework, and theses.",
          monthlyPrice: "$5",
          yearlyPrice: "$48",
          periodLabel: "with valid student ID / .edu",
          cta: "Choose Student",
          ctaHref: "/#download",
          highlighted: true,
          badge: "Best for Campus",
          features: [
            "Everything in Free",
            "Unlimited cloud HTML report publishing",
            "Expanded PhysPy Cloud AI & LaTeX proofreading",
            "Push-to-Talk Voice Prompt Refiner",
            "Sync lab report templates",
          ],
        },
        {
          id: "university",
          name: "University",
          tagline: "Department & campus-wide licensing for labs and lectures.",
          monthlyPrice: "Custom quote",
          yearlyPrice: "Custom quote",
          periodLabel: "campus / annual license",
          cta: "Request University Quote",
          ctaHref: "mailto:kontakt@physpy.dev?subject=University%20License",
          features: [
            "Seat bundles for computer labs & departments",
            "Centralized license management via Admin Panel",
            "Dedicated AI quotas for students & faculty",
            "Ready-to-use lab assignment templates (.ppy)",
            "Onboarding support & institutional invoicing",
          ],
        },
        {
          id: "business",
          name: "Business",
          tagline: "For R&D departments, engineering firms, and industry teams.",
          monthlyPrice: "$19",
          yearlyPrice: "$180",
          periodLabel: "per seat",
          cta: "Contact Sales",
          ctaHref: "mailto:kontakt@physpy.dev?subject=Business%20License",
          features: [
            "Commercial license for industrial & R&D use",
            "Highest AI quotas & priority model routing",
            "Private team reports & access control",
            "Priority engineering support & SLA",
            "Optional private cloud deployment",
          ],
        },
      ],
      tableTitle: "Compare plans",
      tableRows: [
        {
          feature: "Desktop notebook + KaTeX + pint + Pomiar",
          free: "Yes",
          student: "Yes",
          university: "Yes",
          business: "Yes",
        },
        {
          feature: "Local HTML & LaTeX / PDF export",
          free: "Yes",
          student: "Yes",
          university: "Yes",
          business: "Yes",
        },
        {
          feature: "Cloud report publishing (/r/<id>)",
          free: "Up to 3",
          student: "Unlimited",
          university: "Unlimited",
          business: "Unlimited + private",
        },
        {
          feature: "AI Assistant + LaTeX Proofread + Voice PTT",
          free: "Basic quota",
          student: "Expanded",
          university: "Department pool",
          business: "Priority",
        },
        {
          feature: "Team & seat administration",
          free: "—",
          student: "—",
          university: "Department console",
          business: "Enterprise console + SLA",
        },
      ],
      faqTitle: "Frequently Asked Questions",
      faqs: [
        {
          q: "Do I have to pay to use pint units and live KaTeX rendering?",
          a: "No. The core PhysPy experience — editor, Python transpiler, physical units, Pomiar uncertainties, debugger, and local HTML export — is included in the Free plan.",
        },
        {
          q: "How does the Student discount work?",
          a: "The Student plan verifies academic status (e.g., via a university email address) and unlocks unlimited cloud reports and expanded AI quotas at a student-friendly price.",
        },
        {
          q: "How is University licensing billed?",
          a: "Universities and departments can license computer lab seats or campus-wide access on an annual basis with centralized management and formal invoicing.",
        },
      ],
    },
    footer: {
      tagline:
        "Desktop Python + physics/math notebook with units, uncertainties, and shareable HTML reports.",
      product: "Product",
      resources: "Resources",
      legal: "Info",
      links: {
        features: "Features",
        comparison: "Before & After",
        pricing: "Pricing",
        download: "Download",
        reportsInfo: "Reports /r/<id>",
      },
      copyright: "© 2026 PhysPy (Vulpesoft). All rights reserved.",
    },
  },
};

interface I18nContextValue {
  locale: Locale;
  setLocale: (loc: Locale) => void;
  t: Translations;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>("pl");

  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        const saved = window.localStorage.getItem(STORAGE_KEY) as Locale | null;
        if (saved === "pl" || saved === "en") {
          setLocaleState(saved);
        } else if (
          typeof navigator !== "undefined" &&
          !navigator.language.toLowerCase().startsWith("pl")
        ) {
          setLocaleState("en");
        }
      } catch {
        // ignore storage errors
      }
      captureReportReferral();
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  const setLocale = useCallback((loc: Locale) => {
    setLocaleState(loc);
    try {
      window.localStorage.setItem(STORAGE_KEY, loc);
    } catch {
      // ignore
    }
    trackEvent("language_switch", { locale: loc });
  }, []);

  return (
    <I18nContext.Provider
      value={{ locale, setLocale, t: TRANSLATIONS[locale] }}
    >
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used within I18nProvider");
  }
  return ctx;
}
