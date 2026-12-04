# Example dApps for the Concordium blockchain

This repository contains a number of examples of dApp frontends / websites built on top
of the Concordium blockchain. Each service is placed in its own subdirectory.

The service are not full production ready services. They are examples to
demonstrate some specific use-cases. These are provided in the hope that they
can be expanded or evolved into full-fledged services, or just to serve as a
guide in what needs to be done.

The following examples are available.

- [dapp-template](./dapp-template/) serves as a starting point for a dApp frontend with common styling and build setup.

- [signMessage](./signMessage/) demonstrates how to use the endpoint to sign an arbitrary message with the browser wallet or mobile wallet through wallet connect.

- [gallery](./gallery/) demonstrates a gallery which requires the user to authorize using ID proofs from the browser wallet.

- [sponsoredTransactions](./sponsoredTransactions/) demonstrates how a user (without holding CCD in the wallet) can sign a message with the browser wallet and submit the signature to a backend. The backend pays for the transaction fee and submits the sponsored transaction on behalf of the user to the chain.

- [sponsoredTransactionsAuction](./sponsoredTransactionsAuction/) demonstrates how to use a sponsored-transaction-enabled token as a payment method in an auction contract so that the user does not have to hold CCD in their wallet. The user signs a bidding message with the browser wallet and submits the signature to a backend. The backend pays for the transaction fee and submits the sponsored transaction on behalf of the user to the chain.

- [simple age verification](./simpleAgeVerification/) demonstrates in a simple use case of verifying the user's age with the browser wallet.

- [euroe-demo](./euroe-demo/) demonstrates an example frontend and wallet
  interactions of a store that sells restricted items, and supports payment in
  EUROe tokens (or generally any CIS2 token).

- [trackAndTrace](./trackAndTrace/) demonstrates an example frontend, backend, smart contract and event indexer to track items along the supply chain. It also has a [CIS-3](https://proposals.concordium.software/CIS/cis-3.html) sponsored transactions service that is compatible with any CIS-3 contract.

- [compliant-reward-distribution](./compliant-reward-distribution/) demonstrates an airdrop example with an indexer, a frontend, and a backend with signature and ZK proof verification at the backend. The ZK proof is used to ensure `Sybil-resistance/uniqueness` as each identity on the chain can interact with the service with only one of its accounts.

- [testnet-faucet](./testnet-faucet/) implements the Concordium testnet faucet which requires the user to post on X (former Twitter) and complete a CAPTCHA task to claim testnet CCDs. The faucet allows claiming once within a specified timeframe.

- [allowListManagerFaucet](./allowListManagerFaucet/) demonstrates a single or multi-token vending system (Faucet) for PLTs with ID Attribute verification. For PLTs with allow-lists, Users must prove something about themselves (e.g. EU residency) through Concordium ID, and upon successful verification, they are automatically added to a token's allow list and receive an airdrop. The example includes a React frontend, NestJS backend for blockchain operations, and depends on the web3id-verifier-ts service.

- [nft-minting](./nft-minting/) demonstrates how to make a website that allows no-code minting with smart contracts on the Concordium blockchain.

- [piggybank](./piggybank/) demonstrates how of how to integrate with smart contracts on the Concordium blockchain. It both includes a page for a V0 and a V1 version of the piggy bank smart contract.

- [wCCD](./wCCD/) demonstrates how to integrate with smart contracts on the Concordium blockchain. This web app interacts with the wCCD protocol on testnet. The connected account can invoke the wrap/unwrap functions to observe the wCCD balance change of its account.

- [voting](./voting/) demonstrates how to integrate with smart contracts on the Concordium blockchain. You can create and customize your own voting smart contract via the front-end and deploy it to the Concordium chain. The front-end also provides pages to conduct the voting and display the voting results.

- [eSealing](./eSealing/) demonstrates an example of how to integrate with smart contracts on the Concordium blockchain. This web app supports the following two flows with the browser wallet (or wallet connect):
  - Compute the file hash of a selected file => register its file hash in the smart contract
  - Compute the file hash of a selected file => retrieve the time-stamp and witness (sender_account) that registered the file hash

- [external-wallet-web3id](./external-wallet-web3id/) demonstrates issuing a derived ZKP-enabled Concordium Web3 ID credential (with CIS-4 status/revocation) from verified EUDI PID or Google Wallet mDL evidence and verifying predicates through an independent verifier.
