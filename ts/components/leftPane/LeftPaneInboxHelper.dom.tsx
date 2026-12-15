// Copyright 2021 Signal Messenger, LLC
// SPDX-License-Identifier: AGPL-3.0-only

import lodash from 'lodash';
import type { ReactNode, JSX } from 'react';

import type { ToFindType } from './LeftPaneHelper.dom.tsx';
import type {
  ConversationType,
  ShowConversationType,
} from '../../state/ducks/conversations.preload.ts';
import { LeftPaneHelper } from './LeftPaneHelper.dom.tsx';
import { getConversationInDirection } from './getConversationInDirection.dom.ts';
import type { Row } from '../ConversationList.dom.tsx';
import { RowType } from '../ConversationList.dom.tsx';
import type { PropsData as ConversationListItemPropsType } from '../conversationList/ConversationListItem.dom.tsx';
import type { LocalizerType } from '../../types/Util.std.ts';
import { handleKeydownForSearch } from './handleKeydownForSearch.dom.ts';
import { LeftPaneSearchInput } from '../LeftPaneSearchInput.dom.tsx';
import type { ChatFolder } from '../../types/ChatFolder.std.ts';
import { ChatFolderType } from '../../types/ChatFolder.std.ts';
import { AxoButton } from '../../axo/AxoButton.dom.tsx';
import { NavTab, SettingsPage, type Location } from '../../types/Nav.std.ts';
import { tw } from '../../axo/tw.dom.tsx';
import type { GoogleVoiceThreadSummary } from '../../allin/types.std.ts';

const { last } = lodash;

export type LeftPaneInboxPropsType = {
  conversations: ReadonlyArray<ConversationListItemPropsType>;
  archivedConversations: ReadonlyArray<ConversationListItemPropsType>;
  pinnedConversations: ReadonlyArray<ConversationListItemPropsType>;
  isAboutToSearch: boolean;
  isSearchingGlobally: boolean;
  startSearchCounter: number;
  searchDisabled: boolean;
  searchTerm: string;
  searchConversation: undefined | ConversationType;
  selectedChatFolder: ChatFolder | null;
  filterByUnread: boolean;
};

/** AllIn: what AllIn adds to the inbox (shown only in "All chats" without a filter). */
export type AllInInboxData = Readonly<{
  googleVoiceThreads: ReadonlyArray<GoogleVoiceThreadSummary>;
  showFantasy: boolean;
  showMedia?: boolean;
}>;

const NO_ALLIN: AllInInboxData = { googleVoiceThreads: [], showFantasy: false };

// oxlint-disable-next-line react/prefer-function-component
export class LeftPaneInboxHelper extends LeftPaneHelper<LeftPaneInboxPropsType> {
  readonly #conversations: ReadonlyArray<ConversationListItemPropsType>;
  readonly #archivedConversations: ReadonlyArray<ConversationListItemPropsType>;
  readonly #pinnedConversations: ReadonlyArray<ConversationListItemPropsType>;
  readonly #isAboutToSearch: boolean;
  readonly #isSearchingGlobally: boolean;
  readonly #startSearchCounter: number;
  readonly #searchDisabled: boolean;
  readonly #searchTerm: string;
  readonly #searchConversation: undefined | ConversationType;
  readonly #selectedChatFolder: ChatFolder | null;
  readonly #filterByUnread: boolean;
  /** AllIn rows pinned at the very top (Media, Fantasy Football). */
  readonly #topRows: ReadonlyArray<Row>;
  /** Unpinned Signal conversations and Google Voice threads, newest first. */
  readonly #mainRows: ReadonlyArray<Row>;

  constructor({
    conversations,
    archivedConversations,
    pinnedConversations,
    isAboutToSearch,
    isSearchingGlobally,
    startSearchCounter,
    searchDisabled,
    searchTerm,
    searchConversation,
    selectedChatFolder,
    filterByUnread,
  }: Readonly<LeftPaneInboxPropsType>,
  allin: AllInInboxData = NO_ALLIN) {
    super();

    this.#conversations = conversations;
    this.#archivedConversations = archivedConversations;
    this.#pinnedConversations = pinnedConversations;
    this.#isAboutToSearch = isAboutToSearch;
    this.#isSearchingGlobally = isSearchingGlobally;
    this.#startSearchCounter = startSearchCounter;
    this.#searchDisabled = searchDisabled;
    this.#searchTerm = searchTerm;
    this.#searchConversation = searchConversation;
    this.#selectedChatFolder = selectedChatFolder;
    this.#filterByUnread = filterByUnread;

    const showAllIn =
      !filterByUnread &&
      !searchConversation &&
      (selectedChatFolder == null ||
        selectedChatFolder.folderType === ChatFolderType.ALL);
    const topRows: Array<Row> = [];
    if (showAllIn && allin.showMedia) {
      topRows.push({ type: RowType.AllInMedia });
    }
    if (showAllIn && allin.showFantasy) {
      topRows.push({ type: RowType.AllInFantasy });
    }
    this.#topRows = topRows;

    const gvThreads = showAllIn ? allin.googleVoiceThreads : [];
    const mainRows: Array<Row> = [];
    let c = 0;
    let g = 0;
    while (c < conversations.length || g < gvThreads.length) {
      const conversation = conversations[c];
      const thread = gvThreads[g];
      if (
        thread &&
        (!conversation || thread.dateMs > (conversation.lastUpdated ?? 0))
      ) {
        mainRows.push({ type: RowType.AllInGoogleVoice, thread });
        g += 1;
      } else if (conversation) {
        mainRows.push({ type: RowType.Conversation, conversation });
        c += 1;
      }
    }
    this.#mainRows = mainRows;
  }

  /** Changes when rows of a different height move, so the list must re-measure. */
  getRowHeightKey(): string {
    return `${this.#topRows.length}|${this.#pinnedConversations.length}|${this.#hasNotPinned()}`;
  }

  getRowCount(): number {
    let headerCount = 0;
    if (this.#hasPinned()) {
      headerCount += 1;

      if (this.#hasNotPinned()) {
        headerCount += 1;
      }
    }
    const buttonCount = this.#shouldShowArchiveButton() ? 1 : 0;
    return (
      this.#topRows.length +
      headerCount +
      this.#pinnedConversations.length +
      this.#mainRows.length +
      buttonCount
    );
  }

  override getSearchInput({
    clearConversationSearch,
    clearSearchQuery,
    endConversationSearch,
    endSearch,
    i18n,
    showConversation,
    updateSearchTerm,
    updateFilterByUnread,
  }: Readonly<{
    clearConversationSearch: () => unknown;
    clearSearchQuery: () => unknown;
    endConversationSearch: () => unknown;
    endSearch: () => unknown;
    i18n: LocalizerType;
    showConversation: ShowConversationType;
    updateSearchTerm: (searchTerm: string) => unknown;
    updateFilterByUnread: (filterByUnread: boolean) => void;
  }>): ReactNode {
    return (
      <LeftPaneSearchInput
        clearConversationSearch={clearConversationSearch}
        clearSearchQuery={clearSearchQuery}
        endConversationSearch={endConversationSearch}
        endSearch={endSearch}
        disabled={this.#searchDisabled}
        i18n={i18n}
        isSearchingGlobally={this.#isSearchingGlobally}
        searchConversation={this.#searchConversation}
        searchTerm={this.#searchTerm}
        showConversation={showConversation}
        startSearchCounter={this.#startSearchCounter}
        updateSearchTerm={updateSearchTerm}
        onFilterClick={updateFilterByUnread}
        filterButtonEnabled={!this.#searchConversation}
        filterPressed={this.#filterByUnread}
      />
    );
  }

  override getPreRowsNode({
    renderLeftPaneChatFolders,
  }: Readonly<{
    renderLeftPaneChatFolders: () => JSX.Element;
  }>): ReactNode {
    return renderLeftPaneChatFolders();
  }

  override getEmptyViewNode({
    i18n,
    selectedChatFolder,
    changeLocation,
    selectedLocation,
  }: Readonly<{
    i18n: LocalizerType;
    selectedChatFolder: ChatFolder | null;
    changeLocation: (location: Location) => void;
    selectedLocation: Location | undefined;
  }>): ReactNode | null {
    if (this.getRowCount() === 0) {
      if (selectedChatFolder?.folderType === ChatFolderType.CUSTOM) {
        return (
          <EmptyView>
            <h3 className={tw('type-body-large text-primary')}>
              {i18n('icu:LeftPane__EmptyView--WithSelectedChatFolder')}
            </h3>
            <AxoButton.Root
              variant="elevated-secondary"
              size="md"
              onClick={() => {
                changeLocation({
                  tab: NavTab.Settings,
                  details: {
                    page: SettingsPage.EditChatFolder,
                    chatFolderId: selectedChatFolder.id,
                    initChatFolderParams: null,
                    previousLocation: selectedLocation ?? null,
                  },
                });
              }}
            >
              {i18n(
                'icu:LeftPane__EmptyView--WithSelectedChatFolder__FolderSettings'
              )}
            </AxoButton.Root>
          </EmptyView>
        );
      }

      return (
        <EmptyView>
          <h3 className={tw('type-title-medium text-secondary')}>
            {i18n('icu:emptyInbox__title')}
          </h3>
          <p className={tw('type-body-medium text-secondary')}>
            {i18n('icu:emptyInbox__subtitle')}
          </p>
        </EmptyView>
      );
    }

    return null;
  }

  #shouldShowArchiveButton(): boolean {
    if (this.#archivedConversations.length === 0) {
      return false;
    }

    if (
      this.#selectedChatFolder != null &&
      this.#selectedChatFolder.folderType !== ChatFolderType.ALL
    ) {
      return false;
    }

    return true;
  }

  getRow(rowIndex: number): undefined | Row {
    const pinnedConversations = this.#pinnedConversations;
    const archivedConversations = this.#archivedConversations;
    const mainRows = this.#mainRows;

    const archivedConversationsCount = archivedConversations.length;

    let index = rowIndex;

    if (index < this.#topRows.length) {
      return this.#topRows[index];
    }
    index -= this.#topRows.length;

    if (this.#hasPinned()) {
      if (index === 0) {
        return {
          type: RowType.Header,
          getHeaderText: i18n => i18n('icu:LeftPane--pinned'),
        };
      }
      index -= 1;

      if (index < pinnedConversations.length) {
        return {
          type: RowType.Conversation,
          // oxlint-disable-next-line typescript/no-non-null-assertion
          conversation: pinnedConversations[index]!,
        };
      }
      index -= pinnedConversations.length;

      if (this.#hasNotPinned()) {
        if (index === 0) {
          return {
            type: RowType.Header,
            getHeaderText: i18n => i18n('icu:LeftPane--chats'),
          };
        }

        index -= 1;
      }
    }

    if (index < mainRows.length) {
      return mainRows[index];
    }
    index -= mainRows.length;

    if (index === 0 && this.#shouldShowArchiveButton()) {
      return {
        type: RowType.ArchiveButton,
        archivedConversationsCount,
      };
    }
    return undefined;
  }

  override getRowIndexToScrollTo(
    selectedConversationId: undefined | string
  ): undefined | number {
    if (!selectedConversationId) {
      return undefined;
    }

    const isConversationSelected = (
      conversation: Readonly<ConversationListItemPropsType>
    ) => conversation.id === selectedConversationId;

    const fantasyOffset = this.#topRows.length;
    const pinnedConversationIndex = this.#pinnedConversations.findIndex(
      isConversationSelected
    );
    if (pinnedConversationIndex !== -1) {
      return pinnedConversationIndex + 1 + fantasyOffset;
    }

    const conversationIndex = this.#mainRows.findIndex(
      row =>
        row.type === RowType.Conversation &&
        isConversationSelected(row.conversation)
    );
    if (conversationIndex !== -1) {
      const pinnedOffset = this.#pinnedConversations.length;
      const headerOffset = this.#hasPinned() ? 2 : 0;
      return conversationIndex + pinnedOffset + headerOffset + fantasyOffset;
    }

    return undefined;
  }

  override requiresFullWidth(): boolean {
    const hasNoConversations =
      !this.#mainRows.length &&
      !this.#topRows.length &&
      !this.#pinnedConversations.length &&
      !this.#archivedConversations.length;
    return hasNoConversations || this.#isAboutToSearch;
  }

  shouldRecomputeRowHeights(old: Readonly<LeftPaneInboxPropsType>): boolean {
    return old.pinnedConversations.length !== this.#pinnedConversations.length;
  }

  getConversationAndMessageAtIndex(
    conversationIndex: number
  ): undefined | { conversationId: string } {
    const pinnedConversations = this.#pinnedConversations;
    const conversations = this.#conversations;
    const conversation =
      pinnedConversations[conversationIndex] ||
      conversations[conversationIndex - pinnedConversations.length] ||
      last(conversations) ||
      last(pinnedConversations);
    return conversation ? { conversationId: conversation.id } : undefined;
  }

  getConversationAndMessageInDirection(
    toFind: Readonly<ToFindType>,
    selectedConversationId: undefined | string,
    _targetedMessageId: unknown
  ): undefined | { conversationId: string } {
    return getConversationInDirection(
      [...this.#pinnedConversations, ...this.#conversations],
      toFind,
      selectedConversationId
    );
  }

  override onKeyDown(
    event: KeyboardEvent,
    options: Readonly<{
      searchInConversation: (conversationId: string) => unknown;
      selectedConversationId: undefined | string;
      startSearch: () => unknown;
    }>
  ): void {
    handleKeydownForSearch(event, options);
  }

  #hasPinned(): boolean {
    return this.#pinnedConversations.length !== 0;
  }

  #hasNotPinned(): boolean {
    return this.#mainRows.length !== 0;
  }
}

function EmptyView(props: { children: ReactNode }) {
  return (
    <div
      className={tw('flex h-full flex-col items-center justify-center gap-3')}
    >
      {props.children}
    </div>
  );
}
