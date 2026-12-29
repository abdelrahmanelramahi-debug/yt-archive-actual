import type { Metadata } from "next";
import About from "./About";

export const metadata: Metadata = {
  title: "About · La Tafti",
  description: "What La Tafti is, how it finds a scholar's answer, and what it is not.",
};

export default function AboutPage() {
  return <About />;
}
