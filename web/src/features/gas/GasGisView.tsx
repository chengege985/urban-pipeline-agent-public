import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { PRODUCT_EDITION } from "../../shared/config/productEdition";
import { useGasCockpit } from "./GasCockpitProvider";
import {
  CHONGQING_CENTER,
  CHONGQING_DISTRICTS,
  CHONGQING_OUTLINE_COORDS,
  JIALING_RIVER_COORDS,
  YANGTZE_RIVER_COORDS,
  chongqingDistrictSvgViewport,
  findChongqingDistrict,
  projectChongqingCoord,
  summarizeDistrictReadiness,
  type ChongqingZone,
} from "./chongqingDistricts";
import {
  AmapBoundaryError,
  filterAuthorizedAssetFeatures,
  filterAuthorizedEventFeatures,
  loadAmapSdk,
  readAmapBoundary,
  readControlledAmapConfig,
  type AmapLayer,
  type AmapMap,
  type AmapSdk,
} from "./amapLoader";
import { zoomGasViewport, DEFAULT_VIEWPORT, type Viewport } from "./cockpitModel";
import { gasLocationReason, hasAuthorizedGasLocation, relatedAssetIds } from "./presentation";
import { GasMicroPilot } from "./GasMicroPilot";
import { CqLayer, useCqPilot } from "./CqPilot";

const ZONES: readonly ChongqingZone[] = ["主城核心区", "主城新区", "渝东北", "渝东南"];
const DISTRICT_COUNT = CHONGQING_DISTRICTS.length;
const CORE_COUNT = CHONGQING_DISTRICTS.filter(district => district.zone === "主城核心区").length;

function coordsToPath(coords: readonly [number, number][], close = false): string {
  return coords
    .map(([lon, lat], idx) => {
      const { x, y } = projectChongqingCoord(lon, lat);
      return `${idx === 0 ? "M" : "L"}${x} ${y}`;
    })
    .join(" ") + (close ? " Z" : "");
}

export function GasGisView() {
  const c = useGasCockpit();
  const cq = useCqPilot();
  const cqScope = cq?.area?.scope ?? c.route.cqScope;
  const scoped = Boolean(cq);
  const mapMode = scoped && c.route.gasMap === "gis";
  const micro = PRODUCT_EDITION === "project" && c.route.gasMicroPilot === true;
  const [zoneFilter, setZoneFilter] = useState<"all" | ChongqingZone>("all");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [viewport, setViewport] = useState<Viewport>(DEFAULT_VIEWPORT);
  const svgRef = useRef<SVGSVGElement>(null);
  const panRef = useRef<{ x: number; y: number; startX: number; startY: number } | null>(null);
  const amapContainerRef = useRef<HTMLDivElement>(null);

  const amapConfig = useMemo(() => readControlledAmapConfig(), []);
  const [sdkError, setSdkError] = useState<string>();
  const [sdkAttempt, setSdkAttempt] = useState(0);
  const [amap, setAmap] = useState<{ sdk: AmapSdk; map: AmapMap; alive: boolean }>();
  const [baseMode, setBaseMode] = useState<"vector" | "satellite">("vector");
  const satelliteRef = useRef<AmapLayer | undefined>(undefined);

  const selectedDistrict = useMemo(
    () => findChongqingDistrict(c.selectedDistrictId),
    [c.selectedDistrictId],
  );

  const readiness = useMemo(
    () => summarizeDistrictReadiness({
      selectedDistrictId: c.selectedDistrictId,
      districts: c.districts.data,
      districtsStatus: c.districts.status,
      events: c.events.data,
      assetTotal: c.summary.data?.total ?? null,
      caseView: c.caseView.data,
    }),
    [c.selectedDistrictId, c.districts.data, c.districts.status, c.events.data, c.summary.data, c.caseView.data],
  );

  const authorizedEvents = useMemo(
    () => filterAuthorizedEventFeatures(c.events.data?.items ?? []).filter(item => !selectedDistrict || item.event.district_id === selectedDistrict.district_id),
    [c.events.data, selectedDistrict],
  );
  const authorizedAssets = useMemo(() => {
    const pool = [...(c.assets.data?.items ?? [])];
    if (c.asset.data && !pool.some((item) => item.asset_id === c.asset.data!.asset_id)) {
      pool.push(c.asset.data);
    }
    return filterAuthorizedAssetFeatures(pool).filter(item => !selectedDistrict || item.asset.district_id === selectedDistrict.district_id);
  }, [c.assets.data, c.asset.data, selectedDistrict]);

  useEffect(() => {
    setViewport(chongqingDistrictSvgViewport(selectedDistrict));
    if (selectedDistrict) setDrawerOpen(true);
    else setDrawerOpen(false);
  }, [selectedDistrict, c.gisViewportRevision]);

  useEffect(() => {
    if (!amapConfig.configured) return;
    let cancelled = false;
    let activeMap: { sdk: AmapSdk; map: AmapMap; alive: boolean } | undefined;
    setSdkError(undefined);
    loadAmapSdk(amapConfig)
      .then((sdk) => {
        if (cancelled || !amapContainerRef.current) return;
        // Keep the default vector layer so the darkblue map style applies.
        const map = new sdk.Map(amapContainerRef.current, {
          viewMode: "2D", zoom: 8, center: [CHONGQING_CENTER.lon, CHONGQING_CENTER.lat],
          mapStyle: "amap://styles/darkblue", zooms: [2,20], dragEnable:true, scrollWheel:true, touchZoom:true,
        });
        activeMap = { sdk, map, alive: true };
        setAmap(activeMap);
      })
      .catch(() => {
        if (cancelled) return;
        setSdkError("高德 JS API 暂不可用，显示离线行政参考。");
      });
    return () => {
      cancelled = true;
      satelliteRef.current = undefined;
      if (activeMap) { activeMap.alive = false; activeMap.map.destroy(); }
    };
  }, [amapConfig, sdkAttempt]);

  // Add or remove the opaque native satellite layer; pilot overlays stay on top.
  // Always build a fresh layer on activation so tiles retry after a network outage.
  useEffect(() => {
    if (!amap?.alive || !amap.sdk.TileLayer) return;
    if (baseMode === "satellite") {
      if (satelliteRef.current) amap.map.remove(satelliteRef.current);
      satelliteRef.current = new amap.sdk.TileLayer.Satellite({ zIndex: 120 });
      amap.map.add(satelliteRef.current);
    } else if (satelliteRef.current) {
      amap.map.remove(satelliteRef.current);
      satelliteRef.current = undefined;
    }
  }, [amap, baseMode]);

  useEffect(() => {
    const host = amapContainerRef.current;
    if (!mapMode || !amap?.alive || !host) return;
    let delta = 0;
    let lastEvent = 0;
    let lastZoom = 0;
    const onWheel = (event: WheelEvent) => {
      if (!event.deltaY) return;
      event.preventDefault();
      event.stopPropagation();
      const now = performance.now();
      const step = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? host.clientHeight : 1);
      if (now - lastEvent > 220 || delta * step < 0) delta = 0;
      lastEvent = now;
      delta += step;
      if (Math.abs(delta) < 32 || now - lastZoom < 120) return;
      // Map SDK methods keep the native camera, overlays and imagery in sync.
      if (delta < 0) amap.map.zoomIn();
      else amap.map.zoomOut();
      lastZoom = now;
      delta = 0;
    };
    host.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => host.removeEventListener("wheel", onWheel, true);
  }, [amap, mapMode]);

  const adcode = selectedDistrict?.district_id ?? "500000";
  const [retryBoundary, setRetryBoundary] = useState(0);
  const [boundary, setBoundary] = useState<{
    adcode: string; attempt: number;
    result: { rings: unknown[][] } | { error: AmapBoundaryError };
  }>();
  const scope = boundary?.adcode === adcode && boundary.attempt === retryBoundary ? boundary.result : undefined;
  const currentRings = scope && "rings" in scope ? scope.rings : undefined;
  const boundaryIssue = scope && "error" in scope ? scope.error : undefined;
  const amapStatus = currentRings ? "ready" : !amapConfig.configured || sdkError || boundaryIssue ? "fallback" : "loading";
  const amapError = boundaryIssue?.message ?? sdkError;

  useEffect(() => {
    if (!amap || scoped) return;
    const controller = new AbortController();
    setBoundary(undefined);
    const lookup = () => readAmapBoundary(amap.sdk, adcode, controller.signal)
      .then((rings) => {
        if (controller.signal.aborted) return;
        setBoundary({ adcode, attempt: retryBoundary, result: { rings } });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const issue = error instanceof AmapBoundaryError
          ? error : new AmapBoundaryError("高德行政区划暂不可用。", "service");
        setBoundary({ adcode, attempt: retryBoundary, result: { error: issue } });
      });
    const start = window.setTimeout(lookup, 120);
    return () => {
      window.clearTimeout(start);
      controller.abort();
    };
  }, [amap, adcode, retryBoundary, scoped]);

  useEffect(() => {
    const Polygon = amap?.sdk.Polygon;
    if (scoped || micro || !amap || !Polygon || !currentRings) return;
    if (!c.gisLayers.adminRegions) {
      const center = selectedDistrict ? [selectedDistrict.refLon, selectedDistrict.refLat] as [number, number]
        : [CHONGQING_CENTER.lon, CHONGQING_CENTER.lat] as [number, number];
      amap.map.setZoomAndCenter(selectedDistrict ? 10 : 8, center);
      return;
    }
    const overlays = currentRings.map(path => new Polygon({ path, strokeColor: "#76e0e3", strokeWeight: 2,
      fillColor: "#217e9c", fillOpacity: 0.17 }));
    amap.map.add(overlays);
    const side = drawerOpen && (amapContainerRef.current?.clientWidth ?? 0) > 640 ? 270 : 32;
    amap.map.setFitView(overlays, true, [32, 32, 32, side], selectedDistrict ? 13 : 9);
    return () => { if (amap.alive) amap.map.remove(overlays); };
  }, [scoped, micro, amap, selectedDistrict, currentRings, c.gisViewportRevision, c.gisLayers.adminRegions, drawerOpen]);

  useEffect(() => {
    if (scoped || micro || !amap?.sdk.Marker || amapStatus !== "ready") return;
    const Marker = amap.sdk.Marker;
    const positions = [
      ...(c.gisLayers.authorizedAssets ? authorizedAssets : []),
      ...(c.gisLayers.authorizedEvents ? authorizedEvents : []),
    ];
    type ClickableMarker = { on?: (event: string, callback: () => void) => void; off?: (event: string, callback: () => void) => void };
    const handlers: Array<{ marker: unknown; handler: () => void }> = [];
    const features = positions.map((feature) => {
      const marker = new Marker({ position: [feature.gcj02.lon, feature.gcj02.lat] });
      const handler = () => feature.kind === "asset"
        ? c.locateAssetsOnMap({ view: "gis", assetId: feature.asset.asset_id })
        : c.locateAssetsOnMap({ view: "gis", eventId: feature.event.event_id });
      const clickable = marker as ClickableMarker;
      clickable.on?.("click", handler);
      handlers.push({ marker, handler });
      return marker;
    });
    if (!features.length) return;
    amap.map.add(features);
    return () => {
      for (const { marker, handler } of handlers) (marker as ClickableMarker).off?.("click", handler);
      if (amap.alive) amap.map.remove(features);
    };
  }, [scoped, micro, amap, amapStatus, authorizedAssets, authorizedEvents, c.gisLayers.authorizedAssets, c.gisLayers.authorizedEvents, c.locateAssetsOnMap]);

  // 高德底图模式下也要保留区县点位：点击即可选中区县并打开右侧详情。
  useEffect(() => {
    if (scoped || micro || !amap?.sdk.Marker || amapStatus !== "ready" || !c.gisLayers.adminRegions) return;
    const Marker = amap.sdk.Marker;
    type ClickableMarker = { on?: (event: string, callback: () => void) => void; off?: (event: string, callback: () => void) => void };
    const handlers: Array<{ marker: unknown; handler: () => void }> = [];
    const zoneLabel = { "主城核心区": "主城", "主城新区": "新区", "渝东北": "渝东北", "渝东南": "渝东南" } as const;
    const zoneAnchor: Record<keyof typeof zoneLabel, { lon: number; lat: number }> = {
      "主城核心区": { lon: 106.55, lat: 29.56 },
      "主城新区": { lon: 105.72, lat: 29.22 },
      "渝东北": { lon: 108.4, lat: 31.05 },
      "渝东南": { lon: 108.2, lat: 29.2 },
    };
    const centerOf = (items: typeof CHONGQING_DISTRICTS) => zoneAnchor[items[0].zone];
    const specs = zoneFilter === "all"
      ? (Object.keys(zoneLabel) as Array<keyof typeof zoneLabel>).map((zone) => {
        const items = CHONGQING_DISTRICTS.filter((district) => district.zone === zone);
        const pos = centerOf(items);
        return {
          pos, text: `${zoneLabel[zone]} ${items.length}`, cluster: true,
          title: `${zone} ${items.length} 个区县，点击展开`,
          selected: items.some((district) => district.district_id === c.selectedDistrictId),
          onClick: () => { setZoneFilter(zone); amap.map.setZoomAndCenter(zone === "主城核心区" ? 11 : 9, [pos.lon, pos.lat]); },
        };
      })
      : CHONGQING_DISTRICTS.filter((district) => district.zone === zoneFilter).map((district) => ({
        pos: { lon: district.refLon, lat: district.refLat }, text: district.shortName, cluster: false,
        title: `${district.name} · ${district.zone}`,
        selected: c.selectedDistrictId === district.district_id,
        onClick: () => c.selectDistrict(district.district_id, true),
      }));
    const markers = specs.map((spec) => {
      const label = document.createElement("div");
      label.className = `gas-amap-district-dot${spec.cluster ? " is-cluster" : ""}${spec.selected ? " is-selected" : ""}`;
      label.textContent = spec.text;
      const marker = new Marker({
        position: [spec.pos.lon, spec.pos.lat], content: label, anchor: "center",
        title: spec.title, zIndex: spec.cluster ? 200 : spec.selected ? 140 : 120,
      });
      (marker as ClickableMarker).on?.("click", spec.onClick);
      handlers.push({ marker, handler: spec.onClick });
      return marker;
    });
    if (!markers.length) return;
    amap.map.add(markers);
    return () => {
      for (const { marker, handler } of handlers) (marker as ClickableMarker).off?.("click", handler);
      if (amap.alive) amap.map.remove(markers);
    };
  }, [scoped, micro, amap, amapStatus, zoneFilter, c.selectedDistrictId, c.selectDistrict, c.gisLayers.adminRegions]);

  useEffect(() => {
    const element = svgRef.current;
    if (!element || amapStatus === "ready") return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const matrix = element.getScreenCTM();
      const point = matrix ? new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse()) : { x: 500, y: 320 };
      setViewport((current) => zoomGasViewport(current, event.deltaY > 0 ? 0.9 : 1.12, point));
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [amapStatus]);

  const toSvgPoint = (event: ReactPointerEvent<SVGSVGElement>) => {
    const matrix = event.currentTarget.getScreenCTM();
    return matrix ? new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse()) : { x: event.clientX, y: event.clientY };
  };

  const outlinePath = useMemo(() => coordsToPath(CHONGQING_OUTLINE_COORDS, true), []);
  const yangtzePath = useMemo(() => coordsToPath(YANGTZE_RIVER_COORDS), []);
  const jialingPath = useMemo(() => coordsToPath(JIALING_RIVER_COORDS), []);
  const visibleDistricts = useMemo(
    () => zoneFilter === "all" ? CHONGQING_DISTRICTS : CHONGQING_DISTRICTS.filter((d) => d.zone === zoneFilter),
    [zoneFilter],
  );

  function selectDistrictFromToolbar(districtId: string | null) {
    if (!districtId) setZoneFilter("all");
    c.selectDistrict(districtId, true);
  }

  const selectedAsset = c.asset.data;
  const selectedEvent = c.route.gasAssetId ? null : c.event.data;
  const selected = selectedAsset ?? selectedEvent;
  const selectedEventRelatedIds = selectedEvent ? relatedAssetIds(selectedEvent) : [];
  const canUseTopology = c.mapping.edgeIds.length + c.mapping.nodeIds.length > 0;

  const openMain = () => c.go({cqScope:"main", gasMicroPilot:undefined, gasDistrictId:"500103", gasMap:"gis", topic:undefined,
    gasSection:"events", gasEventId:undefined, gasAssetId:undefined, gasObservation:undefined});
  const online = scoped ? mapMode && Boolean(amap?.sdk.Polyline && amap.sdk.Marker) : amapStatus === "ready";
  return (
    <div className="gas-topology-shell gas-gis-shell" data-testid="gas-gis-view" aria-label={scoped ? "渝中试点 GIS 视图" : micro ? "渝中区微区 GIS 视图" : "重庆全域行政 GIS 视图"} data-gis-mode={online ? "ready" : amapStatus}
      data-gis-adcode={adcode} data-gis-error={boundaryIssue?.reason} data-gis-provider-code={boundaryIssue?.providerCode}>
      <div className="gas-map-toolbar gas-gis-toolbar">
        {scoped ? <>
          <span className="gas-map-toolbar-title">渝中区 · 本地试点</span>
          <span className="gas-map-toolbar-actions">
            {online && <><button aria-label="放大地图" onClick={() => amap?.map.zoomIn()}>＋</button><button aria-label="缩小地图" onClick={() => amap?.map.zoomOut()}>－</button>
              <button aria-pressed={baseMode === "satellite"} onClick={() => setBaseMode((mode) => mode === "satellite" ? "vector" : "satellite")}>{baseMode === "satellite" ? "矢量图" : "卫星图"}</button></>}
            {cqScope === "site" ? <button onClick={openMain}>返回主城</button> : <button onClick={() => c.go({cqScope:"site"})}>新东福花园</button>}
            <button onClick={() => c.go({cqScope:undefined, gasMap:"gis", gasDistrictId:undefined, gasMode:"overview"})}>返回重庆全市</button>
          </span>
        </> : micro ? <>
          <span className="gas-map-toolbar-title">示意线位 · 公开样例属性</span>
          <span className="gas-map-toolbar-actions">
            <button type="button" onClick={() => c.go({ gasMicroPilot: undefined })}>返回渝中区地图</button>
          </span>
        </> : <>
        <span className="gas-map-toolbar-title">
          <span className="gas-mode-pill is-emergency" title={amapError ?? undefined}>{amapStatus === "ready" ? "在线区划" : amapStatus === "loading" ? "地图加载中" : "离线区划"}</span>
          {authorizedAssets.length === 0 && <strong className="gas-gis-unavailable-bar" data-testid="gas-gis-unavailable">基础地理图层</strong>}
        </span>
        <div className="gas-gis-controls">
          <label className="gas-gis-district-select">
            <span className="gas-sr-only">选择重庆行政区县</span>
            <select
              aria-label="选择重庆行政区县"
              value={selectedDistrict?.district_id ?? ""}
              onChange={(event) => selectDistrictFromToolbar(event.target.value || null)}
            >
              <option value="">全市域（{DISTRICT_COUNT}个区县）</option>
              {CHONGQING_DISTRICTS.map((d) => (
                <option key={d.district_id} value={d.district_id}>
                  {d.name} · {d.zone}
                </option>
              ))}
            </select>
          </label>
          <span className="gas-map-toolbar-actions">
            <button type="button" aria-label="放大地图" onClick={() => amapStatus === "ready" ? amap?.map.zoomIn() : setViewport((cur) => zoomGasViewport(cur, 1.2))}>＋</button>
            <button type="button" aria-label="缩小地图" onClick={() => amapStatus === "ready" ? amap?.map.zoomOut() : setViewport((cur) => zoomGasViewport(cur, 0.84))}>－</button>
            <button type="button" onClick={() => PRODUCT_EDITION === "project" ? openMain() : selectDistrictFromToolbar("500103")}>聚焦主城</button>
            <button type="button" onClick={() => selectDistrictFromToolbar(null)}>返回重庆全市</button>
            <button type="button" onClick={() => setDrawerOpen((v) => !v)}>{drawerOpen ? "收起区县栏" : "展开区县栏"}</button>
            <button type="button" onClick={() => c.go({ gasMap: "topology" })}>查看管网拓扑图</button>
          </span>
        </div>
        </>}
      </div>

      <div className="gas-map-canvas gas-gis-canvas" data-district-open={drawerOpen} data-testid="gas-central-view">
        {!online && amapStatus === "fallback" && amapConfig.configured && (!scoped || mapMode) && <button type="button" className="gas-gis-retry" onClick={() => amap && !mapMode ? setRetryBoundary(value => value + 1) : setSdkAttempt(value => value + 1)}>{scoped || micro ? "重试在线地图" : "重试在线边界"}</button>}
        {amapConfig.configured && <div ref={amapContainerRef} className="gas-amap-host" data-testid="gas-amap-host"
          aria-hidden={!online}
          style={online ? undefined : { opacity: 0, visibility: "hidden", pointerEvents: "none" }} />}
        {scoped ? <CqLayer key={cqScope} amap={online ? amap : undefined} host={amapContainerRef.current}
          satellite={amapConfig.cqSatellite} mapStatus={mapMode ? online ? "ready" : amapStatus : undefined} /> : micro ? <GasMicroPilot amap={online ? amap : undefined} host={amapContainerRef.current} /> : <>
        {amapStatus !== "ready" && (
          <svg
            ref={svgRef}
            viewBox="0 0 1000 640"
            role="img"
            aria-label={`重庆市${DISTRICT_COUNT}区县行政参考底图`}
            data-testid="gas-gis-canvas"
            onPointerDown={(event) => {
              const target = event.target as Element;
              if (target.closest("[data-district-id], [data-authorized-event], [data-authorized-asset]")) return;
              const start = toSvgPoint(event);
              panRef.current = { x: viewport.x, y: viewport.y, startX: start.x, startY: start.y };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              if (!panRef.current) return;
              const next = toSvgPoint(event);
              const start = panRef.current;
              setViewport((cur) => ({ ...cur, x: start.x + next.x - start.startX, y: start.y + next.y - start.startY }));
            }}
            onPointerUp={() => { panRef.current = null; }}
            onPointerCancel={() => { panRef.current = null; }}
          >
            <rect className="gas-map-background" width="1000" height="640" />
            <g data-testid="gas-gis-viewport-transform" data-zoom={viewport.zoom} transform={`translate(${viewport.x} ${viewport.y}) scale(${viewport.zoom})`}>
              {c.gisLayers.adminRegions ? (
                <>
                  <path d={outlinePath} className="gas-gis-chongqing-boundary" />
                  <path d={yangtzePath} className="gas-gis-river" />
                  <path d={jialingPath} className="gas-gis-river is-tributary" />
                </>
              ) : null}

              {c.gisLayers.adminRegions && visibleDistricts.map((district) => {
                const pos = projectChongqingCoord(district.refLon, district.refLat);
                const selected = c.selectedDistrictId === district.district_id;
                const isCoreCluster = district.zone === "主城核心区" && viewport.zoom < 1.8 && !selected;
                if (isCoreCluster && district.district_id !== "500103") return null;
                return (
                  <g
                    key={district.district_id}
                    data-district-id={district.district_id}
                    className={`gas-gis-district-node${selected ? " is-selected" : ""}${isCoreCluster ? " is-cluster" : ""}`}
                    role="button"
                    tabIndex={0}
                    aria-label={isCoreCluster ? `聚焦主城核心区${CORE_COUNT}区` : `定位重庆区县 ${district.name}`}
                    onClick={() => {
                      if (isCoreCluster) {
                        setZoneFilter("主城核心区");
                        c.selectDistrict("500103", true);
                      } else {
                        c.selectDistrict(district.district_id, true);
                      }
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        c.selectDistrict(district.district_id, true);
                      }
                    }}
                  >
                    <circle className="gas-gis-hit-area" cx={pos.x} cy={pos.y} r={isCoreCluster ? 16 : 13} />
                    <circle cx={pos.x} cy={pos.y} r={isCoreCluster ? 11 : selected ? 8 : 5} />
                    <text
                      x={district.district_id === "500120" && viewport.zoom < 1.8 && !selected ? pos.x - 9 : pos.x}
                      y={district.district_id === "500120" && viewport.zoom < 1.8 && !selected ? pos.y + 4 : pos.y - (isCoreCluster ? 14 : 10)}
                      textAnchor={district.district_id === "500120" && viewport.zoom < 1.8 && !selected ? "end" : "middle"}
                    >
                      {isCoreCluster ? `主城${CORE_COUNT}区 (点击展开)` : district.shortName}
                    </text>
                  </g>
                );
              })}

              {c.gisLayers.authorizedEvents && authorizedEvents.map((feat) => {
                const pos = projectChongqingCoord(feat.gcj02.lon, feat.gcj02.lat);
                return (
                  <g key={feat.event.event_id} data-authorized-event={feat.event.event_id} className="gas-gis-auth-marker" role="button" tabIndex={0}
                    aria-label={`打开事件 ${feat.event.event_id}`} onClick={() => c.locateAssetsOnMap({ view: "gis", eventId: feat.event.event_id })}
                    onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); c.locateAssetsOnMap({ view: "gis", eventId: feat.event.event_id }); } }}>
                    <circle className="gas-gis-hit-area" cx={pos.x} cy={pos.y} r="16" />
                    <circle cx={pos.x} cy={pos.y} r="7" />
                    <text x={pos.x + 9} y={pos.y + 4}>{feat.event.event_id}</text>
                  </g>
                );
              })}

              {c.gisLayers.authorizedAssets && authorizedAssets.map((feat) => {
                const pos = projectChongqingCoord(feat.gcj02.lon, feat.gcj02.lat);
                return (
                  <g key={feat.asset.asset_id} data-authorized-asset={feat.asset.asset_id} className="gas-gis-auth-marker is-asset" role="button" tabIndex={0}
                    aria-label={`打开资产 ${feat.asset.asset_id}`} onClick={() => c.locateAssetsOnMap({ view: "gis", assetId: feat.asset.asset_id })}
                    onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); c.locateAssetsOnMap({ view: "gis", assetId: feat.asset.asset_id }); } }}>
                    <rect className="gas-gis-hit-area" x={pos.x - 13} y={pos.y - 13} width="26" height="26" />
                    <rect x={pos.x - 4} y={pos.y - 4} width="8" height="8" />
                    <text x={pos.x + 8} y={pos.y + 3}>{feat.asset.asset_id}</text>
                  </g>
                );
              })}
            </g>
          </svg>
        )}

        {(selected || c.lastLocateNotice) ? (
          <div className="gas-gis-locate-banner" data-testid="gas-gis-locate-banner">
            <strong>{selectedAsset ? `资产定位校验：${selectedAsset.asset_id}` : selectedEvent ? `事件定位校验：${selectedEvent.event_id}` : "地图定位提示"}</strong>
            {selected ? <p>
              {selectedEvent ? `已关联 ${selectedEventRelatedIds.length} 项资产。` : null}
              {gasLocationReason(selected)} location_status={selected.location_status ?? "unknown"}，district_id={selected.district_id ?? "未映射"}。
            </p> : null}
            {c.lastLocateNotice ? <p>{c.lastLocateNotice}</p> : null}
            {selected && !hasAuthorizedGasLocation(selected) ? (
              <div className="gas-gis-locate-actions">
                {canUseTopology ? <button type="button" onClick={c.focusTopology}>
                  {selectedAsset ? "在管网示意图中查看" : `在管网示意图中标出 ${selectedEventRelatedIds.length} 项`}
                </button> : <p>这个对象还不能放到管网示意图上。</p>}
              </div>
            ) : null}
          </div>
        ) : null}

        {drawerOpen ? (
          <aside className="gas-district-panel" data-testid="gas-district-panel" aria-label="重庆区县信息面板">
            <div className="gas-district-panel-head">
              <strong>{selectedDistrict ? `${selectedDistrict.name} (${selectedDistrict.district_id})` : `重庆全域 · ${DISTRICT_COUNT}区县概览`}</strong>
              <span>{selectedDistrict ? selectedDistrict.zone : `区县接口: ${readiness.backendStatus}`}</span>
            </div>
            <div className="gas-zone-pills" role="group" aria-label="片区筛选">
              <button type="button" aria-pressed={zoneFilter === "all"} onClick={() => setZoneFilter("all")}>全部({DISTRICT_COUNT})</button>
              {ZONES.map((zone) => (
                <button key={zone} type="button" aria-pressed={zoneFilter === zone} onClick={() => setZoneFilter(zone)}>{zone}</button>
              ))}
            </div>
            <dl className="gas-fields">
              <div><dt>燃气区县数据接口</dt><dd>{readiness.backendStatus} / {readiness.backendDataMode}</dd></div>
              <div><dt>燃气数据区县条数</dt><dd>{readiness.backendTotal} 条</dd></div>
              <div><dt>行政边界</dt><dd>{amapStatus === "ready" ? "高德 DistrictSearch · GCJ-02" : "离线示意参考"}</dd></div>
              <div><dt>当前范围授权设施</dt><dd>{authorizedAssets.length ? authorizedAssets.length + " 项" : "暂无已授权资产"}</dd></div>
              <div><dt>区县事件映射</dt><dd>{selectedDistrict ? (readiness.selectedDistrictEventCount ?? "unavailable（未映射）") : `${readiness.mappedEventCount} / ${(c.events.data?.items ?? []).length}`}</dd></div>
              <div><dt>区县资产映射</dt><dd>{readiness.mappedAssetCount} / {readiness.totalAssetsKnown ?? "—"}（其余无区县字段）</dd></div>
              <div><dt>区划登记版本</dt><dd><a href="https://mzj.cq.gov.cn/zwgk_218/zfxxgkml/tzgg/202601/t20260119_15332641.html"
                target="_blank" rel="noreferrer">重庆市民政局 · 2025-12</a></dd></div>
            </dl>
            <p className="gas-window-note">{amapStatus === "ready"
              ? "高德提供行政边界参考。燃气设施和事件按已授权坐标展示。"
              : readiness.limitations[0]}</p>
          </aside>
        ) : null}

        <div className="gas-map-gesture-hint">拖动平移 · 滚轮缩放 · 点击区县居中 · 选择区县查看详情 · 返回重庆全市</div>
        </>}
      </div>

      {!scoped && !micro && <div className="gas-map-bottombar" data-testid="gas-gis-layers">
        <div className="gas-layer-toggles" aria-label="GIS地图图层管理">
          <label><input type="checkbox" checked={c.gisLayers.adminRegions} onChange={() => c.toggleGisLayer("adminRegions")} />重庆区县</label>
          <label><input type="checkbox" checked={c.gisLayers.authorizedAssets} onChange={() => c.toggleGisLayer("authorizedAssets")} />真实管线（{authorizedAssets.length}）</label>
          <label><input type="checkbox" checked={c.gisLayers.authorizedEvents} onChange={() => c.toggleGisLayer("authorizedEvents")} />真实事件（{authorizedEvents.length}）</label>
        </div>
        <p className="gas-map-selection" role="status">
          {amapStatus === "ready" ? "在线地图" : "高德运行配置待提供"} · 已授权坐标 {authorizedAssets.length}
        </p>
      </div>}
    </div>
  );
}
