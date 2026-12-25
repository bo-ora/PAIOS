Feature: Rich reports
  On request the bot turns a chat's information into a compact visual report, in whatever form fits the request. A report is one or two screens holding only what matters. Definition of Done item 9.

  Scenario: Sends an interactive report as an HTML file

    Given the family chat holds a discussed plan for a trip to Lyon with 4 stages
    When the owner asks in the family chat "show our Lyon plan as an overview I can drill into"
    # one self-contained file arrives
    Then the bot sends 1 HTML file to the family chat
    And the file opens without a network connection
    And the file loads nothing from another host
    And the report shows 4 top-level stages
    And each stage expands to show its details

  Scenario: Sends a chart as an image

    Given the family chat holds monthly food spending for 6 months
    When the owner asks in the family chat "chart our food spending"
    # the chart shows in the chat
    Then the bot sends 1 image to the family chat
    And the chart has 6 data points
    And the chart has a title and labelled axes

  Scenario: Picks the form from the request
    The tree is one form among several. The request decides.

    Given the family chat holds a discussed plan for a trip to Lyon with dated steps
    When the owner asks in the family chat "show the Lyon trip as a timeline"
    # the report is a timeline
    Then the bot sends 1 HTML file to the family chat
    And the report form is: timeline
    When the owner asks in the family chat "make slides about the Lyon trip"
    # the report is a slide deck
    Then the bot sends 1 HTML file to the family chat
    And the report form is: slides

  Scenario: Keeps a report to two screens

    Given the family chat holds 300 messages about the Lyon trip
    When the owner asks in the family chat "give me a report on the Lyon trip"
    # the report is compact
    Then the bot sends 1 HTML file to the family chat
    And the report is at most 2 screens tall on a phone
    And details beyond that are collapsed

  Scenario: Builds a report only from the chat it was asked in

    Given the private chat holds the owner's notes on a surprise gift
    And the family chat holds a discussed plan for a trip to Lyon
    When the wife asks in the family chat "give me a report on everything we are planning"
    # the private chat is not used
    Then memory of the family chat is searched
    And no other chat's memory is searched

  Scenario: Lists the sources a report was built from

    When the owner asks in the family chat "give me a report on the Lyon trip"
    # the report can be traced
    Then the report has a sources section
    And every source is a message in the family chat or a web link

  Scenario: Says so when there is nothing to report

    Given the family chat holds no message about Japan
    When the owner asks in the family chat "give me a report on our Japan trip"
    # no empty report is sent
    Then the bot sends no file
    And the reply states that the chat holds nothing on this
