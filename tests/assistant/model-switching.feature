Feature: Replaceable model
  The model that does the reasoning is a setting, not a dependency. The same system runs on a local model, a Claude Code subscription or a Codex subscription. Storing messages never needs a model, and personal content leaves this machine only when the owner has chosen a cloud model. Definition of Done item 10.

  Scenario: Answers through the Claude Code subscription

    Given the main model setting is: claude-subscription
    When the owner asks in the private chat "what is planned for today?"
    # the configured provider is used
    Then the request is sent to the Claude Code subscription
    And the bot sends 1 reply to the private chat

  Scenario: Answers through the Codex subscription

    Given the main model setting is: codex-subscription
    When the owner asks in the private chat "what is planned for today?"
    # the configured provider is used
    Then the request is sent to the Codex subscription
    And the bot sends 1 reply to the private chat

  Scenario: Answers through a local model with the network off

    Given the main model setting is: local
    And the model providers on the internet are unreachable
    When the owner asks in the private chat "what did I note yesterday?"
    # the answer is produced on this machine
    Then the request is sent to the local model
    And no request leaves this machine
    And the bot sends 1 reply to the private chat

  Scenario: Switches provider by changing one setting

    Given the main model setting is: claude-subscription
    When the main model setting is changed to codex-subscription and the system is restarted
    # nothing else had to change
    Then no source file is changed
    And the request is sent to the Codex subscription
    And memory of the private chat is unchanged

  Scenario: Keeps every provider to the same contract
    A provider that passes the contract can replace another without touching the rest of the system.

    When the model provider contract runs against each configured provider
    # all of them pass
    Then claude-subscription passes the model provider contract
    And codex-subscription passes the model provider contract
    And local passes the model provider contract

  Scenario: Stores messages without a model whatever the main model is
    Storing every message must not spend the subscription allowance.

    Given the main model setting is: claude-subscription
    When a message is stored in the family chat
    # the subscription is not used
    Then the message is written to the local store
    And no model is called
    And no request is sent to the Claude Code subscription

  Scenario: Tells the person when the provider's limit is reached

    Given the main model setting is: claude-subscription
    And the subscription reports that its usage limit is reached
    When the owner asks in the private chat "what is planned for today?"
    # the bot explains and loses nothing
    Then the question is stored in the memory of the private chat
    And the failure is logged
    And the bot reports that the model limit is reached and when it resets

  Scenario: Keeps the memory store to its contract
    The store behind chat memory is replaceable too; whichever one is configured must prove chat isolation.

    When the memory store contract runs against the configured store
    # it passes
    Then the store saves and finds a memory within one chat
    And the store finds nothing across chats
    And the store refuses a request without a chat identity
    And the store keeps memories after a restart

  Scenario: Keeps personal content local unless the owner chose a cloud model
    The default never sends chat content off this machine. A cloud model is an explicit choice by the owner, per chat.

    Given the main model setting is: local
    And the family chat holds the message "The food budget is 600 a month"
    When the wife asks in the family chat "what is the food budget?"
    # the answer is produced on this machine
    Then the request is sent to the local model
    And no request leaves this machine
    When the wife pings the bot to use the Claude Code subscription for the family chat
    # only the owner can make that choice
    Then the bot refuses: manage permissions is not permitted for the wife
    And the main model setting is: local
