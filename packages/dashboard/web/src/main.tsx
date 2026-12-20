import "./prefs.ts"; // First, so the page never flashes the wrong theme.
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { start } from "./state.ts";
import "./styles/index.css";

createRoot(document.getElementById("root") as HTMLElement).render(<App />);
void start();
