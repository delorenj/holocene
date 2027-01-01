import "../hub/hub.css";
import "./mobile.css";
import { MobileApp } from "./mobile-app";

export const metadata = {
  title: "Holocene · Mobile",
  description: "The registered device farm as the hub observes it, and Add device"
};

export default function Page() {
  return <MobileApp />;
}
