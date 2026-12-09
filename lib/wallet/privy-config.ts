import {
  createWalletCreationOnLoginPlugin,
  dataSuffix,
  type PrivyClientConfig,
  type User,
} from "@privy-io/react-auth";
import { DATA_SUFFIX } from "@/lib/utils/builder-code";

const walletCreationPluginOptions = {
  shouldCreateWallet: ({ user }: { user: User }) =>
    user.customMetadata?.["alchemy_org_id"] === undefined,
};

export function getPrivyConfig(): PrivyClientConfig {
  return {
    loginMethods: ["email", "google", "passkey", "twitch"],
    appearance: {
      theme: "dark",
      accentColor: "#676FFF",
    },
    plugins: [
      createWalletCreationOnLoginPlugin(walletCreationPluginOptions),
      ...(DATA_SUFFIX ? [dataSuffix(DATA_SUFFIX)] : []),
    ],
    embeddedWallets: {
      ethereum: {
        createOnLogin: "users-without-wallets",
      },
    },
  };
}
