import { useEffect, useState } from "react";

const validPages = new Set(["index", "about", "blog", "contact", "fellowship", "publications", "research"]);
const pageDataCache = new Map();
const pendingPageLoads = new Map();
const hintedResources = new Set();

function warmResources(data) {
  const hint = (rawUrl, as) => {
    const href = new URL(rawUrl, window.location.href).href;
    const key = `${as}:${href}`;
    if (hintedResources.has(key)) return;
    hintedResources.add(key);
    const link = document.createElement("link");
    link.rel = "preload";
    link.as = as;
    link.href = href;
    link.setAttribute("fetchpriority", "low");
    document.head.append(link);
  };
  data.links.forEach((href) => hint(href, "style"));
  data.scripts.filter((script) => script.src).forEach((script) => hint(script.src, "script"));
}

function loadPageDocument(page) {
  if (pageDataCache.has(page)) return Promise.resolve(pageDataCache.get(page));
  if (pendingPageLoads.has(page)) return pendingPageLoads.get(page);

  const request = fetch(`/legacy/${page}.html`)
    .then((response) => {
      if (!response.ok) throw new Error("This page could not be loaded.");
      return response.text();
    })
    .then((source) => {
      const parsed = new DOMParser().parseFromString(source, "text/html");
      const scripts = [...parsed.body.querySelectorAll("script")].map((script) => ({
        src: script.getAttribute("src"),
        type: script.getAttribute("type"),
        text: script.textContent || ""
      }));
      parsed.body.querySelectorAll("script").forEach((script) => script.remove());
      const data = {
        page,
        title: parsed.title,
        html: parsed.body.innerHTML,
        styles: [...parsed.head.querySelectorAll("style")].map((style) => style.textContent || ""),
        links: [...parsed.head.querySelectorAll('link[rel="stylesheet"]')]
          .map((link) => new URL(link.getAttribute("href"), window.location.href).href),
        scripts
      };
      pageDataCache.set(page, data);
      pendingPageLoads.delete(page);
      warmResources(data);
      return data;
    }, (error) => {
      pendingPageLoads.delete(page);
      throw error;
    });
  pendingPageLoads.set(page, request);
  return request;
}

function pageFromPath(pathname, hash = "") {
  const name = pathname.split("/").filter(Boolean).pop()?.replace(/\.html$/i, "") || "index";
  if (name === "faculty" || hash === "#faculty") return "about";
  return validPages.has(name) ? name : null;
}

function currentPage() {
  return pageFromPath(location.pathname, location.hash) || "index";
}

function pathFor(page, hash = "") {
  if (page === "about" && (hash === "#faculty" || location.pathname.replace(/\.html$/i, "") === "/faculty")) return "/faculty";
  return page === "index" ? "/" : `/${page}`;
}

export default function App() {
  const [page, setPage] = useState(currentPage);
  const [documentData, setDocumentData] = useState(null);
  const [readyPage, setReadyPage] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const blockContextMenu = (event) => event.preventDefault();
    const blockInspectShortcuts = (event) => {
      const key = event.key.toLowerCase();
      const modifier = event.ctrlKey || event.metaKey;
      const inspectShortcut = (modifier && event.shiftKey && ["i", "j", "c"].includes(key))
        || (modifier && !event.shiftKey && key === "u")
        || (event.metaKey && event.altKey && ["i", "j", "c", "u"].includes(key));
      if (event.key === "F12" || inspectShortcut) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };

    document.addEventListener("contextmenu", blockContextMenu, true);
    window.addEventListener("keydown", blockInspectShortcuts, true);
    return () => {
      document.removeEventListener("contextmenu", blockContextMenu, true);
      window.removeEventListener("keydown", blockInspectShortcuts, true);
    };
  }, []);

  useEffect(() => {
    const cleanPath = pathFor(page, location.hash);
    const cleanHash = cleanPath === "/faculty" ? "" : location.hash;
    if (location.pathname !== cleanPath || location.hash !== cleanHash) {
      history.replaceState({}, "", `${cleanPath}${location.search}${cleanHash}`);
    }
  }, []);

  useEffect(() => {
    const onPopState = () => setPage(currentPage());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setReadyPage(null);
    setError("");
    const cached = pageDataCache.get(page);
    const pageRequest = cached ? Promise.resolve(cached) : loadPageDocument(page);
    pageRequest
      .then((data) => { if (!cancelled) setDocumentData(data); })
      .catch((loadError) => { if (!cancelled) setError(loadError.message); });
    return () => { cancelled = true; };
  }, [page]);

  useEffect(() => {
    if (readyPage !== page) return undefined;
    const warmOtherPages = () => {
      validPages.forEach((candidate) => {
        if (candidate !== page) loadPageDocument(candidate).catch(() => {});
      });
    };
    if ("requestIdleCallback" in window) {
      const idleId = window.requestIdleCallback(warmOtherPages, { timeout: 1800 });
      return () => window.cancelIdleCallback(idleId);
    }
    const timerId = window.setTimeout(warmOtherPages, 400);
    return () => window.clearTimeout(timerId);
  }, [readyPage, page]);

  useEffect(() => {
    if (!documentData || documentData.page !== page) return undefined;
    document.title = documentData.title || "Georbit";
    const styleNodes = documentData.styles.map((css) => {
      const node = document.createElement("style");
      node.dataset.georbitPageStyle = page;
      node.textContent = css;
      document.head.append(node);
      return node;
    });
    const linkNodes = documentData.links.map((href) => {
      const node = document.createElement("link");
      node.rel = "stylesheet";
      node.href = href;
      node.dataset.georbitPageStyle = page;
      document.head.append(node);
      return node;
    });

    let stopped = false;
    const waitForStylesheet = (node) => new Promise((resolve) => {
      if (node.sheet) return resolve();
      const finish = () => resolve();
      node.addEventListener("load", finish, { once: true });
      node.addEventListener("error", finish, { once: true });
      if (node.sheet) finish();
    });
    const runScripts = async () => {
      await Promise.all(linkNodes.map(waitForStylesheet));
      if (stopped) return;
      const host = document.querySelector(".legacy-page");
      for (const source of documentData.scripts) {
        if (stopped || !host) return;
        const script = document.createElement("script");
        if (source.type) script.type = source.type;
        if (source.src) {
          script.src = source.src;
          await new Promise((resolve) => {
            script.onload = resolve;
            script.onerror = resolve;
            host.append(script);
          });
        } else {
          script.textContent = source.text;
          host.append(script);
        }
      }
      if (stopped) return;
      setReadyPage(page);
    };
    runScripts();
    return () => {
      stopped = true;
      styleNodes.forEach((node) => node.remove());
      linkNodes.forEach((node) => node.remove());
    };
  }, [documentData, page]);

  useEffect(() => {
    if (readyPage !== page) return;
    const targetId = location.pathname.replace(/\/$/, "") === "/faculty"
      ? "faculty"
      : decodeURIComponent(location.hash.slice(1));
    if (!targetId) return;
    requestAnimationFrame(() => document.getElementById(targetId)?.scrollIntoView({ block: "start" }));
  }, [readyPage, page]);

  function navigate(event) {
    const anchor = event.target.closest("a[href]");
    if (!anchor || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const destination = new URL(anchor.href, location.href);
    if (destination.origin !== location.origin) return;
    const next = pageFromPath(destination.pathname, destination.hash);
    if (!next) return;
    event.preventDefault();
    const targetPath = destination.pathname.replace(/\/$/, "") === "/faculty"
      ? "/faculty"
      : pathFor(next, destination.hash);
    history.pushState({}, "", `${targetPath}${targetPath === "/faculty" ? "" : destination.hash}`);
    if (next === page) {
      const targetId = targetPath === "/faculty" ? "faculty" : decodeURIComponent(destination.hash.slice(1));
      if (targetId) requestAnimationFrame(() => document.getElementById(targetId)?.scrollIntoView({ block: "start" }));
      return;
    }
    const cached = pageDataCache.get(next);
    if (cached) setDocumentData(cached);
    setPage(next);
    if (!destination.hash) window.scrollTo(0, 0);
  }

  function warmLinkedPage(event) {
    const anchor = event.target.closest("a[href]");
    if (!anchor) return;
    const destination = new URL(anchor.href, location.href);
    if (destination.origin !== location.origin) return;
    const targetPage = pageFromPath(destination.pathname, destination.hash);
    if (targetPage && targetPage !== page) loadPageDocument(targetPage).catch(() => {});
  }

  if (error) return <main className="app-message" role="alert">{error}</main>;
  const pageReady = documentData?.page === page && readyPage === page;
  return <div className="react-site" onClick={navigate} onPointerOver={warmLinkedPage} onFocusCapture={warmLinkedPage}>
    {!pageReady && <main className="app-message" aria-live="polite">Loading Georbit…</main>}
    {documentData?.page === page && <div className="legacy-page" data-styles-ready={pageReady ? "true" : undefined} dangerouslySetInnerHTML={{ __html: documentData.html }} />}
  </div>;
}
