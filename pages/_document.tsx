import { Head, Html, Main, NextScript } from "next/document";

export default function Document() {
  return (
    <Html lang="pt-BR">
      <Head>
        {/* Ensure the page doesn't stay blank if client JS errors before Next removes its anti-FOUC style. */}
        <style>{`body{display:block !important}`}</style>
      </Head>
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}

