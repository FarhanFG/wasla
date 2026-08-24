import TestConsole from "./TestConsole";

export default function TestPage() {
  const defaultApiKey =
    process.env.NODE_ENV === "production" ? "" : process.env.WASLA_API_KEY || "";

  return <TestConsole defaultApiKey={defaultApiKey} />;
}
