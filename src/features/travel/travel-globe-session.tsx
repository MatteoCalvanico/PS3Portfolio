import { lazy, Suspense } from "react";
import "./travel-globe-session.css";

const TravelGlobeDialog = lazy(() => import("./travel-globe-dialog"));

interface TravelGlobeSessionProps {
  reducedMotion: boolean;
  onClose: () => void;
}

export default function TravelGlobeSession({
  reducedMotion,
  onClose,
}: TravelGlobeSessionProps) {
  return (
    <Suspense
      fallback={
        <div className="travel-globe-loading" role="status">
          <p>Loading Travel Globe…</p>
          <span>Preparing the 3D world map.</span>
        </div>
      }
    >
      <TravelGlobeDialog reducedMotion={reducedMotion} onClose={onClose} />
    </Suspense>
  );
}
