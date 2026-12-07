CLASS zcl_td_json DEFINITION PUBLIC FINAL CREATE PRIVATE.
  PUBLIC SECTION.
    CLASS-METHODS serialize IMPORTING value TYPE any RETURNING VALUE(json) TYPE string.
  PRIVATE SECTION.
    CLASS-METHODS quote IMPORTING value TYPE string RETURNING VALUE(json) TYPE string.
ENDCLASS.

CLASS zcl_td_json IMPLEMENTATION.
  METHOD quote.
    json = value.
    REPLACE ALL OCCURRENCES OF '\' IN json WITH '\\'.
    REPLACE ALL OCCURRENCES OF '"' IN json WITH '\"'.
    REPLACE ALL OCCURRENCES OF cl_abap_char_utilities=>cr_lf IN json WITH '\r\n'.
    REPLACE ALL OCCURRENCES OF cl_abap_char_utilities=>newline IN json WITH '\n'.
    REPLACE ALL OCCURRENCES OF cl_abap_char_utilities=>horizontal_tab IN json WITH '\t'.
    REPLACE ALL OCCURRENCES OF REGEX '[[:cntrl:]]' IN json WITH ' '.
    CONCATENATE '"' json '"' INTO json.
  ENDMETHOD.
  METHOD serialize.
    DATA descriptor TYPE REF TO cl_abap_typedescr.
    DATA structure TYPE REF TO cl_abap_structdescr.
    DATA components TYPE abap_compdescr_tab.
    DATA component LIKE LINE OF components.
    DATA fragment TYPE string.
    DATA name TYPE string.
    DATA text TYPE string.
    DATA separator TYPE string.
    FIELD-SYMBOLS <field> TYPE any.
    FIELD-SYMBOLS <row> TYPE any.
    FIELD-SYMBOLS <table> TYPE ANY TABLE.
    descriptor = cl_abap_typedescr=>describe_by_data( value ).
    CASE descriptor->kind.
      WHEN cl_abap_typedescr=>kind_struct.
        structure ?= descriptor.
        components = structure->components.
        json = '{'.
        LOOP AT components INTO component.
          ASSIGN COMPONENT component-name OF STRUCTURE value TO <field>.
          fragment = serialize( <field> ).
          name = component-name.
          name = quote( name ).
          CONCATENATE json separator name ':' fragment INTO json.
          separator = ','.
        ENDLOOP.
        CONCATENATE json '}' INTO json.
      WHEN cl_abap_typedescr=>kind_table.
        ASSIGN value TO <table>.
        json = '['.
        LOOP AT <table> ASSIGNING <row>.
          fragment = serialize( <row> ).
          CONCATENATE json separator fragment INTO json.
          separator = ','.
        ENDLOOP.
        CONCATENATE json ']' INTO json.
      WHEN cl_abap_typedescr=>kind_elem.
        text = value.
        CASE descriptor->type_kind.
          WHEN cl_abap_typedescr=>typekind_int OR cl_abap_typedescr=>typekind_int1 OR cl_abap_typedescr=>typekind_int2.
            CONDENSE text NO-GAPS.
            json = text.
          WHEN OTHERS.
            json = quote( text ).
        ENDCASE.
      WHEN OTHERS.
        json = 'null'.
    ENDCASE.
  ENDMETHOD.
ENDCLASS.
