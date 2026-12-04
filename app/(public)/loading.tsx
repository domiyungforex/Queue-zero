import { QrLoader } from "@/components/ui/loading";
export default function PublicLoading() { return <main id="main" className="loading-screen"><QrLoader label="Reading QR" /><div className="tm-progress-line" style={{ width: 180 }} aria-hidden="true"><i /></div></main>; }
