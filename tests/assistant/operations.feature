Feature: Operations
  The system can be started with one command, moved to another machine by following the documentation, and trusted to survive restarts and failures. Definition of Done item 11 and the Quality Bar.

  Scenario: Starts everything with one command

    Given the configuration file is filled in
    When the start command is run
    # the whole system is up
    Then the environment check passes
    And the knowledge store is open
    And the local model service is reachable
    And the scheduler is running
    And the bot is connected to Telegram
    And the command reports: ready

  Scenario: Refuses to start on a broken environment
    A half-started system loses messages quietly. Better to stop and say why.

    Given the Telegram bot token is missing from the configuration
    When the start command is run
    # nothing starts and the reason is named
    Then the environment check fails: TELEGRAM_BOT_TOKEN is not set
    And no component is started
    And the command exits with an error

  Scenario: Stops everything with one command

    Given the system is running
    When the stop command is run
    # nothing is left behind
    Then the bot is disconnected from Telegram
    And every component is stopped
    And no message in progress is lost

  Scenario: Reports its health

    Given the system is running
    And the local model service has been stopped by hand
    When the status command is run
    # the broken part is named
    Then bot: connected
    And scheduler: running
    And knowledge store: open
    And local model service: unreachable

  Scenario: Documents every setting
    Moving to another machine must not need the author.

    When the configuration reference is checked against the code
    # nothing is undocumented
    Then every environment variable the code reads is in .env.example
    And every variable in .env.example has a description in the usage guide
    And .env.example holds no real secret

  Scenario: Keeps secrets out of Git and logs

    Given the system has run with a real configuration
    When the repository and the logs are scanned for the configured secrets
    # none are found
    Then no secret is in a tracked file
    And no secret is in a log file
    And the configuration file is ignored by Git

  Scenario: Loses no message while a component is down

    Given the knowledge store is locked by another process
    When the owner writes "We agreed to keep the food budget at 600 a month" in the family chat
    # the message waits instead of vanishing
    Then the message is queued for the memory of the family chat
    And the failure is logged
    When the knowledge store is released
    # the queued message is stored
    Then the message is stored in the memory of the family chat
    And the queue is empty

  Scenario: Catches up on messages sent while the system was off

    Given the system is stopped
    And the wife writes "buy rice and lentils" in the family chat
    When the start command is run
    # the missed message is stored
    Then the message is stored in the memory of the family chat
    And the bot sends nothing

  Scenario: Starts again after the machine restarts

    Given the system was running before the machine restarted
    When the machine finishes starting and the owner logs in
    # the system comes back without being asked
    Then every component is running
    And the bot is connected to Telegram

  Scenario: Installs on a clean machine from the guide

    Given a machine with only the documented prerequisites
    And a copy of the repository and a filled-in configuration file
    When the steps of the usage guide are followed in order
    # the system runs there
    Then the environment check passes
    And the command reports: ready
